import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { wavDurationSeconds } from "../server/wav";
import { generateAfterEffectsScript, parseColor, resolveFonts } from "../shared/afterEffects";
import { DEFAULT_PRESETS } from "../src/constants/presets";

function wav(seconds: number, rate = 16000) {
  const data = Buffer.alloc(Math.round(rate * seconds) * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("wav duration is read from the header", () => {
  const buf = wav(12.5);
  assert.equal(wavDurationSeconds(buf.subarray(0, 150), buf.length), 12.5);
});

test("wav duration can't be under-reported via the header", () => {
  const buf = wav(90);
  buf.writeUInt32LE(32000, 40); // claim 1 second of data
  assert.equal(wavDurationSeconds(buf.subarray(0, 150), buf.length), 90);
});

test("non-wav input is rejected", () => {
  assert.equal(wavDurationSeconds(Buffer.from("not a wav file at all".repeat(5)), 200), null);
});

test("colors parse", () => {
  assert.deepEqual(parseColor("#FFD60A")?.rgb.map((v) => Math.round(v * 255)), [255, 214, 10]);
  assert.equal(parseColor("rgba(0,0,0,0.5)")?.alpha, 0.5);
  assert.equal(parseColor("transparent"), null);
});

test("font stacks map to PostScript names with fallback", () => {
  assert.deepEqual(resolveFonts('"Impact", "Arial Black", sans-serif', true, false), ["Impact", "Arial-Black", "ArialMT"]);
  assert.deepEqual(resolveFonts('"Unknown Font"', false, false), ["ArialMT"]);
});

/** Minimal stand-in for the After Effects scripting DOM. */
function runInMockAE(script: string) {
  const alerts: string[] = [];
  const layers: any[] = [];
  const prop = (): any => {
    const p: any = {
      props: {} as Record<string, any>,
      keys: [] as any[],
      numKeys: 0,
      propertyValueType: 2,
      expression: "",
      setValue(v: any) { p.value = v; },
      setValueAtTime(t: number, v: any) {
        if (!Number.isFinite(t)) throw new Error("bad keyframe time");
        p.keys.push([t, v]);
        p.numKeys = p.keys.length;
      },
      setTemporalEaseAtKey() {},
      property(n: string) { return (p.props[n] ||= prop()); },
      addProperty(n: string) { const c = prop(); p.props[`${n}#${Object.keys(p.props).length}`] = c; return c; },
    };
    return p;
  };
  const layer = (text?: string) => {
    const l = prop();
    l.moveAfter = () => {};
    l.sourceRectAtTime = () => ({ left: -50, top: -20, width: 100, height: 40 });
    if (text !== undefined) l.property("ADBE Text Properties").property("ADBE Text Document").value = { text, resetCharStyle() {} };
    layers.push(l);
    return l;
  };
  class CompItem {
    width = 1080; height = 1920; duration = 1; frameDuration = 1 / 30; name = "Comp";
    layers = { addText: (t: string) => layer(t), addShape: () => layer() };
    openInViewer() {}
  }
  vm.runInNewContext(script, {
    alert: (m: unknown) => alerts.push(String(m)),
    CompItem,
    ParagraphJustification: { LEFT_JUSTIFY: 1, RIGHT_JUSTIFY: 2, CENTER_JUSTIFY: 3 },
    PropertyValueType: { OneD: 1, TwoD: 2, ThreeD: 3 },
    KeyframeEase: function () {},
    app: { project: { activeItem: null, items: { addComp: () => new CompItem() } }, beginUndoGroup() {}, endUndoGroup() {} },
  });
  return { alerts, layers };
}

const ANIMS = ["pop", "bounce", "slide-up", "slide-down", "fade-scale", "blur-reveal", "pulse-glow", "kinetic-zoom", "typewriter", "whip-pan", "swing", "none"] as const;

test("After Effects script runs for every preset × animation, including tricky text", () => {
  const captions = [
    { id: "1", text: 'Say "hello" \\ world', start: 0, end: 1 },
    { id: "2", text: "line break\nhere", start: 1, end: 2 },
    { id: "3", text: "*/ </script>", start: 2, end: 3 },
  ];
  for (const preset of DEFAULT_PRESETS) {
    for (const animationType of ANIMS) {
      const script = generateAfterEffectsScript({
        captions,
        style: { ...preset, animationType, backgroundOpacity: 0.6 },
        width: 1080, height: 1920, fps: 30, duration: 3,
      });
      const { alerts } = runInMockAE(script);
      assert.match(alerts.join(), /imported 3 caption layers/, `${preset.id}/${animationType}: ${alerts.join()}`);
    }
  }
});

test("After Effects script tolerates a partial style object", () => {
  const script = generateAfterEffectsScript({
    captions: [{ id: "1", text: "hi", start: 0, end: 1 }],
    style: {} as any,
    width: 1920, height: 1080, fps: 24, duration: 1,
  });
  assert.match(runInMockAE(script).alerts.join(), /imported 1 caption layers/);
});
