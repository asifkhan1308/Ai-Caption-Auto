/**
 * Spoken-language detection for Whisper, shared by the browser worker and
 * the server. Mirrors OpenAI's reference implementation: run one decoder step
 * after <|startoftranscript|> and pick the most likely language token.
 * (transformers.js on its own silently assumes English.)
 */
type TensorCtor = new (type: string, data: BigInt64Array, dims: number[]) => unknown;

export async function detectLanguage(asr: any, audio: Float32Array, Tensor: TensorCtor): Promise<string> {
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

/** Normalises transformers.js ASR output into plain timed chunks. */
export function asrChunks(out: any): { text: string; start: number; end: number }[] {
  const raw: any[] = (Array.isArray(out) ? out[0] : out)?.chunks ?? [];
  return raw.map((c) => ({
    text: String(c.text ?? ""),
    start: Number(c.timestamp?.[0]),
    end: Number(c.timestamp?.[1]),
  }));
}
