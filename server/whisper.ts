/**
 * Server-side Whisper (transformers.js on onnxruntime-node).
 * Used by the After Effects plugin, whose embedded browser is too old to run
 * Whisper itself. Jobs run one at a time so a burst of requests can't exhaust
 * the server's CPU/RAM.
 */
import { groupWords, segmentsToWords } from "../src/lib/captionGrouping";
import { asrChunks, detectLanguage } from "../shared/whisperLanguage";

export type ServerWhisperModel = "tiny" | "base" | "small";

const pipelines = new Map<string, Promise<any>>();
let queue: Promise<unknown> = Promise.resolve();

async function lib() {
  return import("@huggingface/transformers");
}

async function getPipeline(size: ServerWhisperModel) {
  const { pipeline } = await lib();
  for (const model of [`onnx-community/whisper-${size}_timestamped`, `onnx-community/whisper-${size}`]) {
    if (!pipelines.has(model)) {
      pipelines.set(model, pipeline("automatic-speech-recognition", model, { dtype: "q8" } as any));
    }
    try {
      return await pipelines.get(model)!;
    } catch (err) {
      pipelines.delete(model);
      console.warn(`Could not load ${model}:`, (err as Error).message);
    }
  }
  throw new Error("Speech model unavailable on the server.");
}

/** 16 kHz mono 16-bit PCM WAV -> Float32Array */
export function wavToFloat32(wav: Buffer): Float32Array {
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === "data") {
      const start = offset + 8;
      const end = Math.min(wav.length, start + size);
      const n = Math.floor((end - start) / 2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = wav.readInt16LE(start + i * 2) / 32768;
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAV has no data chunk.");
}

export function transcribeOnServer(
  pcm: Float32Array,
  opts: { model?: ServerWhisperModel; language?: string; translate?: boolean; maxWords?: number }
): Promise<{ captions: { text: string; start: number; end: number }[]; language: string }> {
  const job = queue.then(async () => {
    const { Tensor } = await lib();
    const asr = await getPipeline(opts.model || "base");
    let language = opts.language && opts.language !== "auto" ? opts.language : "";
    if (!language) language = await detectLanguage(asr, pcm, Tensor as any);
    const base = { chunk_length_s: 30, stride_length_s: 5, task: opts.translate ? "translate" : "transcribe", language };
    let words;
    try {
      words = asrChunks(await asr(pcm, { ...base, return_timestamps: "word" }));
    } catch {
      words = segmentsToWords(asrChunks(await asr(pcm, { ...base, return_timestamps: true })));
    }
    return { captions: groupWords(words, { maxWords: opts.maxWords ?? 2 }), language };
  });
  queue = job.catch(() => undefined);
  return job;
}
