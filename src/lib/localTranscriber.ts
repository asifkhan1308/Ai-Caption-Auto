import { groupWords, segmentsToWords, TimedText } from "./captionGrouping";
import type { WhisperModelSize, WorkerResponse } from "../workers/whisper.worker";

export type { WhisperModelSize };

export const LOCAL_MODELS: { id: WhisperModelSize; label: string; size: string; note: string }[] = [
  { id: "tiny", label: "Fast", size: "~40 MB", note: "Quickest, good for clear speech" },
  { id: "base", label: "Balanced", size: "~80 MB", note: "Recommended" },
  { id: "small", label: "Accurate", size: "~250 MB", note: "Best for accents & mixed languages" },
];

/** Spoken languages offered for the on-device engine (Whisper codes). */
export const SPOKEN_LANGUAGES: { code: string; name: string }[] = [
  { code: "auto", name: "Auto-detect" },
  { code: "en", name: "English" },
  { code: "hi", name: "Hindi / Hinglish" },
  { code: "ur", name: "Urdu" },
  { code: "bn", name: "Bengali" },
  { code: "ta", name: "Tamil" },
  { code: "te", name: "Telugu" },
  { code: "mr", name: "Marathi" },
  { code: "gu", name: "Gujarati" },
  { code: "pa", name: "Punjabi" },
  { code: "es", name: "Spanish" },
  { code: "pt", name: "Portuguese" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "it", name: "Italian" },
  { code: "nl", name: "Dutch" },
  { code: "ru", name: "Russian" },
  { code: "uk", name: "Ukrainian" },
  { code: "pl", name: "Polish" },
  { code: "tr", name: "Turkish" },
  { code: "ar", name: "Arabic" },
  { code: "fa", name: "Persian" },
  { code: "id", name: "Indonesian" },
  { code: "vi", name: "Vietnamese" },
  { code: "th", name: "Thai" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "zh", name: "Chinese" },
];

let worker: Worker | null = null;
let busy = false;

function getWorker() {
  worker ||= new Worker(new URL("../workers/whisper.worker.ts", import.meta.url), { type: "module" });
  return worker;
}

/**
 * Transcribes 16 kHz mono PCM on the user's device and returns short
 * caption chunks. The first run downloads the model (cached afterwards).
 */
export function transcribeLocally(
  audio: Float32Array,
  opts: {
    model: WhisperModelSize;
    translateToEnglish?: boolean;
    /** Whisper language code, or "auto" */
    language?: string;
    onProgress?: (stage: string, progress: number) => void;
  }
): Promise<{ captions: TimedText[]; language: string }> {
  if (busy) return Promise.reject(new Error("A transcription is already running."));
  busy = true;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.type === "progress") {
        opts.onProgress?.(msg.stage, msg.progress);
        return;
      }
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      busy = false;
      if (msg.type === "error") {
        reject(new Error(msg.message));
        return;
      }
      const words = msg.wordLevel ? msg.chunks : segmentsToWords(msg.chunks);
      resolve({ captions: groupWords(words), language: msg.language });
    };
    const onError = (e: ErrorEvent) => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
      busy = false;
      worker?.terminate();
      worker = null;
      reject(new Error(e.message || "The speech engine crashed. Try the Fast model or a shorter clip."));
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    // Copy so the caller's buffer stays usable (it is cached for re-runs).
    const copy = audio.slice();
    w.postMessage(
      {
        type: "transcribe",
        audio: copy,
        model: opts.model,
        task: opts.translateToEnglish ? "translate" : "transcribe",
        language: opts.language || "auto",
      },
      [copy.buffer]
    );
  });
}
