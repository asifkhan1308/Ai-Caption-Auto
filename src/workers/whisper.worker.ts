/// <reference lib="webworker" />
/**
 * On-device speech recognition with Whisper (transformers.js).
 * Runs entirely in the user's browser — no API key, no server cost.
 * Uses WebGPU when available, otherwise WebAssembly.
 */
import { pipeline, env, Tensor } from "@huggingface/transformers";

env.allowLocalModels = false;

export type WhisperModelSize = "tiny" | "base" | "small";

export type WorkerRequest = {
  type: "transcribe";
  audio: Float32Array;
  model: WhisperModelSize;
  task: "transcribe" | "translate";
  /** Whisper language code (e.g. "hi"), or "auto" to detect it */
  language: string;
};

export type WorkerResponse =
  | { type: "progress"; stage: string; progress: number }
  | {
      type: "result";
      chunks: { text: string; start: number; end: number }[];
      wordLevel: boolean;
      device: string;
      language: string;
    }
  | { type: "error"; message: string };

const post = (msg: WorkerResponse) => (self as unknown as Worker).postMessage(msg);

let webgpu: Promise<boolean> | null = null;
function hasWebGPU(): Promise<boolean> {
  webgpu ||= (async () => {
    try {
      const gpu = (navigator as any).gpu;
      return Boolean(gpu && (await gpu.requestAdapter()));
    } catch {
      return false;
    }
  })();
  return webgpu;
}

const cache = new Map<string, Promise<any>>();

async function load(size: WhisperModelSize) {
  const device = (await hasWebGPU()) ? "webgpu" : "wasm";
  // *_timestamped exports include the cross-attention outputs needed for
  // word-level timestamps; plain exports are the fallback.
  const candidates = [`onnx-community/whisper-${size}_timestamped`, `onnx-community/whisper-${size}`];

  for (const model of candidates) {
    const key = `${model}|${device}`;
    if (!cache.has(key)) {
      const files: Record<string, { loaded: number; total: number }> = {};
      cache.set(
        key,
        pipeline("automatic-speech-recognition", model, {
          device,
          dtype: device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8",
          progress_callback: (p: any) => {
            if (p.status === "progress" && p.file && p.total) {
              files[p.file] = { loaded: p.loaded, total: p.total };
              const all = Object.values(files);
              const pct = all.reduce((a, f) => a + f.loaded, 0) / all.reduce((a, f) => a + f.total, 0);
              post({
                type: "progress",
                stage: "Downloading speech model (first time only)…",
                progress: Math.round(pct * 100),
              });
            }
          },
        } as any)
      );
    }
    try {
      return { asr: await cache.get(key)!, device, model };
    } catch (err) {
      cache.delete(key);
      console.warn(`Could not load ${model}`, err);
    }
  }
  throw new Error("Could not load the speech model. Check your internet connection and try again.");
}

/**
 * Spoken-language detection, as in OpenAI's reference implementation:
 * run a single decoder step after <|startoftranscript|> and pick the most
 * likely language token. (transformers.js otherwise assumes English.)
 */
async function detectLanguage(asr: any, audio: Float32Array): Promise<string> {
  const gc = asr.model.generation_config;
  if (!gc?.is_multilingual || !gc.lang_to_id) return "en";
  // Skip a leading second (often silence/music) when the clip is long enough.
  const startAt = audio.length > 16000 * 12 ? 16000 : 0;
  const { input_features } = await asr.processor(audio.subarray(startAt, startAt + 16000 * 30));
  const out = await asr.model({
    input_features,
    decoder_input_ids: new Tensor("int64", BigInt64Array.from([BigInt(gc.decoder_start_token_id)]), [1, 1]),
  });
  const vocab = out.logits.dims[out.logits.dims.length - 1];
  const data = out.logits.data as Float32Array;
  const last = data.subarray(data.length - vocab);
  let best = "<|en|>";
  let bestScore = -Infinity;
  for (const [token, id] of Object.entries(gc.lang_to_id as Record<string, number>)) {
    if (last[id] > bestScore) {
      bestScore = last[id];
      best = token;
    }
  }
  return best.replace(/^<\|(.*)\|>$/, "$1");
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  if (req.type !== "transcribe") return;
  try {
    post({ type: "progress", stage: "Loading speech model…", progress: 0 });
    const { asr, device } = await load(req.model);

    let language = req.language;
    if (!language || language === "auto") {
      post({ type: "progress", stage: "Detecting spoken language…", progress: 100 });
      language = await detectLanguage(asr, req.audio);
    }

    post({
      type: "progress",
      stage: `Transcribing on your device (${device === "webgpu" ? "GPU" : "CPU"})…`,
      progress: 100,
    });

    const base = { chunk_length_s: 30, stride_length_s: 5, task: req.task, language };
    let wordLevel = true;
    let out: any;
    try {
      out = await asr(req.audio, { ...base, return_timestamps: "word" });
    } catch (err) {
      // Model without alignment heads: fall back to sentence timestamps.
      console.warn("Word timestamps unavailable, using segment timestamps", err);
      wordLevel = false;
      out = await asr(req.audio, { ...base, return_timestamps: true });
    }

    const raw: any[] = (Array.isArray(out) ? out[0] : out)?.chunks ?? [];
    const chunks = raw.map((c) => ({
      text: String(c.text ?? ""),
      start: Number(c.timestamp?.[0]),
      end: Number(c.timestamp?.[1]),
    }));
    post({ type: "result", chunks, wordLevel, device, language });
  } catch (err: any) {
    post({ type: "error", message: err?.message || String(err) });
  }
};
