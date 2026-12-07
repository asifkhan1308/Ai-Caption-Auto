/**
 * Audio helpers for the AE panel: decode what After Effects renders
 * (WAV or AIFF/AIFC, any common bit depth), downmix to mono, resample to
 * 16 kHz and re-encode as the compact WAV the API expects.
 */

export interface DecodedAudio {
  samples: Float32Array; // mono, -1..1
  sampleRate: number;
}

function readExtended80(view: DataView, offset: number): number {
  // IEEE 754 80-bit extended precision (AIFF sample rate)
  const exp = view.getUint16(offset) & 0x7fff;
  const hi = view.getUint32(offset + 2);
  const lo = view.getUint32(offset + 6);
  if (exp === 0 && hi === 0 && lo === 0) return 0;
  const sign = view.getUint16(offset) & 0x8000 ? -1 : 1;
  return sign * (hi * 2 ** (exp - 16383 - 31) + lo * 2 ** (exp - 16383 - 63));
}

function decodePcm(
  view: DataView,
  start: number,
  frames: number,
  channels: number,
  bits: number,
  littleEndian: boolean,
  isFloat: boolean
): Float32Array {
  const bytes = bits / 8;
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const o = start + (i * channels + c) * bytes;
      let v: number;
      if (isFloat) {
        v = bits === 64 ? view.getFloat64(o, littleEndian) : view.getFloat32(o, littleEndian);
      } else if (bits === 8) {
        // WAV 8-bit is unsigned, AIFF 8-bit is signed
        v = littleEndian ? (view.getUint8(o) - 128) / 128 : view.getInt8(o) / 128;
      } else if (bits === 16) {
        v = view.getInt16(o, littleEndian) / 32768;
      } else if (bits === 24) {
        const b0 = view.getUint8(o), b1 = view.getUint8(o + 1), b2 = view.getUint8(o + 2);
        let x = littleEndian ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
        if (x & 0x800000) x -= 0x1000000;
        v = x / 8388608;
      } else if (bits === 32) {
        v = view.getInt32(o, littleEndian) / 2147483648;
      } else {
        throw new Error(`Unsupported bit depth: ${bits}`);
      }
      sum += v;
    }
    out[i] = sum / channels;
  }
  return out;
}

export function decodeWav(buf: ArrayBuffer): DecodedAudio {
  const view = new DataView(buf);
  const tag = (o: number) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file.");
  let offset = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      let format = view.getUint16(body, true);
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true); // WAVE_FORMAT_EXTENSIBLE
      fmt = {
        format,
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV is missing its format header.");
      if (fmt.format !== 1 && fmt.format !== 3) throw new Error("Compressed WAV isn't supported.");
      const avail = Math.min(size, view.byteLength - body);
      const frames = Math.floor(avail / ((fmt.bits / 8) * fmt.channels));
      return {
        samples: decodePcm(view, body, frames, fmt.channels, fmt.bits, true, fmt.format === 3),
        sampleRate: fmt.rate,
      };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("WAV has no audio data.");
}

export function decodeAiff(buf: ArrayBuffer): DecodedAudio {
  const view = new DataView(buf);
  const tag = (o: number) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
  const form = tag(8);
  if (tag(0) !== "FORM" || (form !== "AIFF" && form !== "AIFC")) throw new Error("Not an AIFF file.");
  let offset = 12;
  let comm: { channels: number; frames: number; bits: number; rate: number; little: boolean; float: boolean } | null = null;
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4);
    const body = offset + 8;
    if (id === "COMM") {
      let little = false;
      let float = false;
      if (form === "AIFC" && size >= 22) {
        const comp = tag(body + 18);
        if (comp === "sowt") little = true;
        else if (comp === "fl32" || comp === "FL32" || comp === "fl64") float = true;
        else if (comp !== "NONE" && comp !== "twos") throw new Error(`Compressed AIFF (${comp}) isn't supported.`);
      }
      comm = {
        channels: view.getUint16(body),
        frames: view.getUint32(body + 2),
        bits: view.getUint16(body + 6),
        rate: readExtended80(view, body + 8),
        little,
        float,
      };
    } else if (id === "SSND") {
      if (!comm) throw new Error("AIFF is missing its COMM chunk.");
      const dataStart = body + 8 + view.getUint32(body);
      const bytesPerFrame = (comm.bits / 8) * comm.channels;
      const frames = Math.min(comm.frames, Math.floor((view.byteLength - dataStart) / bytesPerFrame));
      return {
        samples: decodePcm(view, dataStart, frames, comm.channels, comm.bits, comm.little, comm.float),
        sampleRate: comm.rate,
      };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("AIFF has no audio data.");
}

export function decodeAudioFile(buf: ArrayBuffer): DecodedAudio {
  const head = new Uint8Array(buf, 0, 4);
  const magic = String.fromCharCode(...head);
  if (magic === "RIFF") return decodeWav(buf);
  if (magic === "FORM") return decodeAiff(buf);
  throw new Error("Unrecognised audio format from After Effects.");
}

/** Box-filtered resample (averages the source window for each output sample). */
export function resample(input: Float32Array, fromRate: number, toRate = 16000): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const a = i * ratio;
    const b = Math.min(input.length, a + Math.max(1, ratio));
    let sum = 0;
    let n = 0;
    for (let j = Math.floor(a); j < b; j++) {
      sum += input[j];
      n++;
    }
    out[i] = n ? sum / n : 0;
  }
  return out;
}

export function encodeWav16(samples: Float32Array, rate = 16000): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}
