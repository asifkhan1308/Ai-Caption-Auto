import { test } from "node:test";
import assert from "node:assert/strict";
import { groupWords, normalizeWords, segmentsToWords } from "../src/lib/captionGrouping";

const w = (text: string, start: number, end: number) => ({ text, start, end });

test("groups words into short captions", () => {
  const out = groupWords([w(" This", 0, 0.2), w(" is", 0.2, 0.3), w(" really", 0.3, 0.6), w(" cool", 0.6, 0.9)]);
  assert.deepEqual(out.map((c) => c.text), ["This is", "really cool"]);
  assert.equal(out[0].start, 0);
  assert.equal(out[1].end, 0.9);
});

test("a long pause starts a new caption", () => {
  const out = groupWords([w("Wait", 0, 0.3), w("what", 1.5, 1.8)]);
  assert.deepEqual(out.map((c) => c.text), ["Wait", "what"]);
  assert.equal(out[0].end, 0.3, "gap over 0.5s is not bridged");
});

test("punctuation ends a caption and short gaps are bridged", () => {
  const out = groupWords([w("Hi.", 0, 0.3), w("Welcome", 0.4, 0.8), w("back", 0.8, 1.1)]);
  assert.deepEqual(out.map((c) => c.text), ["Hi.", "Welcome back"]);
  assert.equal(out[0].end, 0.4);
});

test("drops non-speech tags and merges stray punctuation", () => {
  const out = normalizeWords([w(" [Music]", 0, 1), w(" Hello", 1, 1.3), w(",", 1.3, 1.3), w(" world", 1.4, 1.7)]);
  assert.deepEqual(out.map((x) => x.text), ["Hello,", "world"]);
});

test("repairs missing or overlapping timestamps", () => {
  const out = normalizeWords([w("a", 0, 0.5), w("b", 0.4, NaN), w("c", NaN, NaN)]);
  for (let i = 1; i < out.length; i++) assert.ok(out[i].start >= out[i - 1].end);
  for (const x of out) assert.ok(x.end > x.start);
});

test("segment-level fallback spreads words across the segment", () => {
  const words = segmentsToWords([w(" one two three", 2, 5)]);
  assert.equal(words.length, 3);
  assert.equal(words[0].start, 2);
  assert.ok(Math.abs(words[2].end - 5) < 1e-9);
});

test("elisions stay attached to their word", () => {
  const out = groupWords([w(" J", 0, 0.1), w("'adore,", 0.1, 0.5), w(" je", 0.6, 0.7), w(" n", 0.7, 0.8), w("'aime", 0.8, 1.0), w(" pas.", 1.0, 1.3)]);
  assert.deepEqual(out.map((c) => c.text), ["J'adore,", "je n'aime", "pas."]);
});
