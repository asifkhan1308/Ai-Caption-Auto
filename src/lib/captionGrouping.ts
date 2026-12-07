/**
 * Turns raw speech-recognition output into short, punchy caption chunks
 * (1–3 words) suited to vertical short-form video.
 */

export interface TimedText {
  text: string;
  start: number;
  end: number;
}

export interface GroupOptions {
  /** max words per caption */
  maxWords?: number;
  /** a silence longer than this (s) always starts a new caption */
  maxGap?: number;
  /** a caption never spans longer than this (s) */
  maxDuration?: number;
  /** a caption never holds more characters than this */
  maxChars?: number;
}

const SENTENCE_END = /[.!?…。！？]["')\]]*$/;
const CLAUSE_END = /[,;:，、]["')\]]*$/;

/** Clean up word tokens from Whisper and drop empty / non-speech tokens. */
export function normalizeWords(words: TimedText[]): TimedText[] {
  const out: TimedText[] = [];
  for (const w of words) {
    const text = w.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    // Whisper sometimes emits non-speech annotations like [Music] or (laughs)
    if (/^[[(♪].*[\])♪]$/.test(text)) continue;
    let start = Number.isFinite(w.start) ? w.start : out.length ? out[out.length - 1].end : 0;
    let end = Number.isFinite(w.end) ? w.end : start + 0.3;
    if (out.length && start < out[out.length - 1].end) start = out[out.length - 1].end;
    if (end <= start) end = start + 0.12;
    // Pure punctuation, and elision pieces like "'aime" (French j'aime,
    // English don't), belong to the previous word.
    const prev = out[out.length - 1];
    if (
      prev &&
      (/^[^\p{L}\p{N}]+$/u.test(text) || /^['’]/.test(text) || /['’]$/.test(prev.text))
    ) {
      out[out.length - 1].text += text;
      out[out.length - 1].end = Math.max(out[out.length - 1].end, end);
      continue;
    }
    out.push({ text, start, end });
  }
  return out;
}

export function groupWords(words: TimedText[], opts: GroupOptions = {}): TimedText[] {
  const maxWords = opts.maxWords ?? 2;
  const maxGap = opts.maxGap ?? 0.35;
  const maxDuration = opts.maxDuration ?? 1.6;
  const maxChars = opts.maxChars ?? 18;

  const clean = normalizeWords(words);
  const groups: TimedText[] = [];
  let cur: TimedText[] = [];

  const flush = () => {
    if (!cur.length) return;
    groups.push({
      text: cur.map((w) => w.text).join(" "),
      start: cur[0].start,
      end: cur[cur.length - 1].end,
    });
    cur = [];
  };

  for (const w of clean) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const joined = cur.map((x) => x.text).join(" ") + " " + w.text;
      if (
        cur.length >= maxWords ||
        w.start - last.end > maxGap ||
        w.end - cur[0].start > maxDuration ||
        joined.length > maxChars
      ) {
        flush();
      }
    }
    cur.push(w);
    if (SENTENCE_END.test(w.text) || CLAUSE_END.test(w.text)) flush();
  }
  flush();

  // Hold each caption until the next one starts if the pause is short,
  // so captions don't flicker off between words.
  for (let i = 0; i < groups.length - 1; i++) {
    const gap = groups[i + 1].start - groups[i].end;
    if (gap > 0 && gap < 0.5) groups[i].end = groups[i + 1].start;
  }
  return groups.map((g) => ({
    text: g.text,
    start: Math.round(g.start * 1000) / 1000,
    end: Math.round(g.end * 1000) / 1000,
  }));
}

/**
 * Fallback when only sentence-level timestamps are available: spread each
 * segment's words across its duration, weighted by word length.
 */
export function segmentsToWords(segments: TimedText[]): TimedText[] {
  const words: TimedText[] = [];
  for (const seg of segments) {
    const parts = seg.text.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const dur = Math.max(0.1, seg.end - seg.start);
    const weights = parts.map((p) => Math.max(2, p.length));
    const total = weights.reduce((a, b) => a + b, 0);
    let t = seg.start;
    parts.forEach((p, i) => {
      const d = (dur * weights[i]) / total;
      words.push({ text: p, start: t, end: t + d });
      t += d;
    });
  }
  return words;
}
