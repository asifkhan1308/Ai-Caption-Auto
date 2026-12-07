import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { decodeAudioFile, encodeWav16, resample } from "../ae-plugin/src/audio";
import { wavDurationSeconds } from "../server/wav";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const dir = mkdtempSync(join(tmpdir(), "csp-audio-"));

/** 1.5 s stereo 440 Hz tone at 48 kHz in the given container/codec. */
function tone(file: string, codec: string[]) {
  const out = join(dir, file);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.5", "-ac", "2", ...codec, out]);
  const b = readFileSync(out);
  // ffmpeg's own decode, averaged to mono, is the reference
  const ref = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-af", "pan=mono|c0=0.5*c0+0.5*c1", "-f", "f32le", "-"], { maxBuffer: 1 << 26 });
  return {
    buf: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    ref: new Float32Array(ref.buffer.slice(ref.byteOffset, ref.byteOffset + ref.byteLength)),
  };
}

const FORMATS: [string, string[]][] = [
  ["s16.wav", ["-c:a", "pcm_s16le"]],
  ["s24.wav", ["-c:a", "pcm_s24le"]],
  ["s32.wav", ["-c:a", "pcm_s32le"]],
  ["f32.wav", ["-c:a", "pcm_f32le"]],
  ["u8.wav", ["-c:a", "pcm_u8"]],
  ["s16.aif", ["-c:a", "pcm_s16be"]],
  ["s24.aif", ["-c:a", "pcm_s24be"]],
  ["f32.aifc", ["-c:a", "pcm_f32be", "-f", "aiff"]],
];

for (const [name, codec] of FORMATS) {
  test(`decodes AE audio: ${name}`, { skip: !hasFfmpeg && "ffmpeg not installed" }, () => {
    const { buf, ref } = tone(name, codec);
    const d = decodeAudioFile(buf);
    assert.equal(d.sampleRate, 48000);
    assert.equal(d.samples.length, ref.length);
    let maxErr = 0, peak = 0;
    for (let i = 0; i < ref.length; i++) {
      maxErr = Math.max(maxErr, Math.abs(d.samples[i] - ref[i]));
      peak = Math.max(peak, Math.abs(d.samples[i]));
    }
    assert.ok(peak > 0.05, `silent decode (peak ${peak})`);
    assert.ok(maxErr < (name.startsWith("u8") ? 0.01 : 1e-4), `max error ${maxErr}`);

    const pcm = resample(d.samples, d.sampleRate, 16000);
    assert.ok(Math.abs(pcm.length - 24000) < 20);
    const wav = encodeWav16(pcm, 16000);
    assert.equal(Math.round(wavDurationSeconds(Buffer.from(wav), wav.length) * 10) / 10, 1.5);
  });
}

test("rejects unknown audio", () => {
  assert.throws(() => decodeAudioFile(new Uint8Array(64).buffer));
});

/** Mock After Effects DOM for host.jsx. */
function loadHost(opts: { audio?: boolean; templates?: string[]; produce?: boolean; noComp?: boolean }) {
  const files = new Set<string>();
  const queue: any[] = [{ render: true }, { render: false }];
  const om: any = {
    templates: opts.templates ?? ["Lossless", "AIFF 48kHz", "WAV Audio Only"],
    applied: null,
    applyTemplate(t: string) { om.applied = t; },
    setSettings() { throw new Error("unsupported"); },
    file: null,
  };
  function File(this: any, p: string) {
    this.fsName = p;
    Object.defineProperty(this, "exists", { get: () => files.has(p) });
    this.remove = () => files.delete(p);
  }
  class CompItem {
    name = "Main";
    width = 1080;
    height = 1920;
    duration = 12.5;
    frameRate = 30;
    numLayers = 2;
    layer(i: number) {
      return { hasAudio: i === 2 && opts.audio !== false, audioEnabled: true };
    }
  }
  const comp = opts.noComp ? null : new CompItem();
  const rq = {
    get numItems() { return queue.length; },
    item: (i: number) => queue[i - 1],
    items: {
      add(c: any) {
        const it = { comp: c, render: true, outputModule: () => om, remove() { queue.splice(queue.indexOf(it), 1); } };
        queue.push(it);
        return it;
      },
    },
    render() {
      if (opts.produce !== false && om.file) files.add(om.file.fsName);
    },
  };
  const ctx: any = {
    app: { project: { activeItem: comp, renderQueue: rq }, beginSuppressDialogs() {}, endSuppressDialogs() {} },
    CompItem,
    File,
    Folder: { temp: { fsName: "/tmp/ae", getFiles: () => [] } },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(join(import.meta.dirname, "../ae-plugin/host/host.jsx"), "utf8"), ctx);
  return { ctx, queue, om, files };
}

test("host.jsx reports comp info as JSON", () => {
  const { ctx } = loadHost({});
  assert.deepEqual(JSON.parse(ctx.csp_getCompInfo()), {
    ok: true, name: "Main", width: 1080, height: 1920, duration: 12.5, fps: 30, audioLayers: 1,
  });
  assert.equal(JSON.parse(loadHost({ noComp: true }).ctx.csp_getCompInfo()).ok, false);
});

test("host.jsx renders comp audio with a WAV template and restores the queue", () => {
  const { ctx, queue, om } = loadHost({});
  const r = JSON.parse(ctx.csp_renderAudio());
  assert.equal(r.ok, true);
  assert.match(r.path, /^\/tmp\/ae\/csp_audio_\d+\.wav$/);
  assert.equal(om.applied, "WAV Audio Only");
  assert.equal(queue.length, 2, "temp render item removed");
  assert.deepEqual(queue.map((q) => q.render), [true, false], "paused items restored");
});

test("host.jsx falls back to AIFF and reports failures", () => {
  const aiff = loadHost({ templates: ["Lossless", "AIFF 48kHz"] });
  assert.match(JSON.parse(aiff.ctx.csp_renderAudio()).path, /\.aif$/);

  assert.match(JSON.parse(loadHost({ audio: false }).ctx.csp_renderAudio()).error, /no audible/);
  assert.match(JSON.parse(loadHost({ templates: ["Lossless"] }).ctx.csp_renderAudio()).error, /template/);
  const none = loadHost({ produce: false });
  assert.match(JSON.parse(none.ctx.csp_renderAudio()).error, /didn't produce/);
  assert.equal(none.queue.length, 2);
});

test("host.jsx JSON escapes tricky strings", () => {
  const { ctx } = loadHost({});
  const s = 'a "q" \\ \n\t  é';
  assert.equal(JSON.parse(ctx.csp_json({ s })).s, s);
});

test("plugin build output exists after build:plugin", { skip: !existsSync("ae-plugin/dist") && "not built" }, () => {
  for (const f of ["panel.js", "index.html", "panel.css", "host/host.jsx", "CSXS/manifest.xml"]) {
    assert.ok(existsSync(join("ae-plugin/dist", f)), f);
  }
});
