/**
 * Generates an Adobe After Effects ExtendScript (.jsx) that rebuilds the
 * captions as native, fully editable text layers — timed, styled and animated.
 *
 * Usage in AE:  File > Scripts > Run Script File...  (select the .jsx)
 *  - If a composition is open/selected, captions are added to it.
 *  - Otherwise a new composition is created with the exported dimensions.
 *
 * NOTE: ExtendScript is ES3. The runtime portion below deliberately avoids
 * let/const, arrow functions, template literals, Array.prototype.map, etc.
 */
import type { CaptionItem, PresetStyle } from "../src/types";

export interface AEExportInput {
  captions: CaptionItem[];
  style: PresetStyle;
  width: number;
  height: number;
  fps: number;
  duration: number;
  projectName?: string;
  /**
   * Plugin mode: no alert dialogs; the script's completion value is
   * "ok:<count>" or "error:<message>" for the panel to display.
   */
  silent?: boolean;
}

type RGB = [number, number, number];

export function parseColor(input: string | undefined): { rgb: RGB; alpha: number } | null {
  if (!input) return null;
  const c = input.trim().toLowerCase();
  if (c === "transparent" || c === "none") return null;
  let m = c.match(/^#([0-9a-f]{3})$/);
  if (m) {
    const [r, g, b] = m[1].split("").map((h) => parseInt(h + h, 16) / 255);
    return { rgb: [r, g, b], alpha: 1 };
  }
  m = c.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/);
  if (m) {
    const r = parseInt(m[1].slice(0, 2), 16) / 255;
    const g = parseInt(m[1].slice(2, 4), 16) / 255;
    const b = parseInt(m[1].slice(4, 6), 16) / 255;
    const a = m[2] ? parseInt(m[2], 16) / 255 : 1;
    return { rgb: [r, g, b], alpha: a };
  }
  m = c.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const p = m[1].split(",").map((s) => parseFloat(s));
    if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) {
      return {
        rgb: [p[0] / 255, p[1] / 255, p[2] / 255],
        alpha: Number.isFinite(p[3]) ? p[3] : 1,
      };
    }
  }
  return null;
}

/** Map CSS font stacks to the PostScript names After Effects expects. */
const FONT_MAP: Record<string, { regular: string; bold: string; italic?: string; boldItalic?: string }> = {
  impact: { regular: "Impact", bold: "Impact" },
  "arial black": { regular: "Arial-Black", bold: "Arial-Black" },
  arial: { regular: "ArialMT", bold: "Arial-BoldMT", italic: "Arial-ItalicMT", boldItalic: "Arial-BoldItalicMT" },
  montserrat: { regular: "Montserrat-Regular", bold: "Montserrat-Bold", italic: "Montserrat-Italic", boldItalic: "Montserrat-BoldItalic" },
  "plus jakarta sans": { regular: "PlusJakartaSans-Regular", bold: "PlusJakartaSans-Bold", italic: "PlusJakartaSans-Italic", boldItalic: "PlusJakartaSans-BoldItalic" },
  "trebuchet ms": { regular: "TrebuchetMS", bold: "TrebuchetMS-Bold", italic: "TrebuchetMS-Italic", boldItalic: "Trebuchet-BoldItalic" },
  georgia: { regular: "Georgia", bold: "Georgia-Bold", italic: "Georgia-Italic", boldItalic: "Georgia-BoldItalic" },
  "times new roman": { regular: "TimesNewRomanPSMT", bold: "TimesNewRomanPS-BoldMT", italic: "TimesNewRomanPS-ItalicMT", boldItalic: "TimesNewRomanPS-BoldItalicMT" },
  verdana: { regular: "Verdana", bold: "Verdana-Bold", italic: "Verdana-Italic", boldItalic: "Verdana-BoldItalic" },
  "jetbrains mono": { regular: "JetBrainsMono-Regular", bold: "JetBrainsMono-Bold", italic: "JetBrainsMono-Italic", boldItalic: "JetBrainsMono-BoldItalic" },
  "courier new": { regular: "CourierNewPSMT", bold: "CourierNewPS-BoldMT", italic: "CourierNewPS-ItalicMT", boldItalic: "CourierNewPS-BoldItalicMT" },
};

export function resolveFonts(fontFamily: string, bold: boolean, italic: boolean): string[] {
  const families = fontFamily
    .split(",")
    .map((f) => f.trim().replace(/^["']|["']$/g, "").toLowerCase())
    .filter(Boolean);
  const out: string[] = [];
  for (const fam of families) {
    const f = FONT_MAP[fam];
    if (!f) continue;
    const pick =
      bold && italic ? f.boldItalic || f.bold : bold ? f.bold : italic ? f.italic || f.regular : f.regular;
    if (!out.includes(pick)) out.push(pick);
  }
  out.push("ArialMT"); // universal fallback
  return out;
}

export function applyTextCase(text: string, textCase: PresetStyle["textCase"]) {
  if (textCase === "uppercase") return text.toUpperCase();
  if (textCase === "lowercase") return text.toLowerCase();
  if (textCase === "capitalize") return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  return text;
}

export function isHighlighted(text: string, triggerWords: string) {
  if (!triggerWords) return false;
  const lower = text.toLowerCase();
  return triggerWords
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .some((t) => lower.includes(t));
}

/** JSON is a valid ES3 literal except for U+2028/2029 line separators. */
function toES3Literal(value: unknown) {
  return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function generateAfterEffectsScript(input: AEExportInput): string {
  // The style arrives from the client: fill gaps so a partial object can't crash generation.
  const style: PresetStyle = {
    ...input.style,
    name: String(input.style?.name ?? "Custom"),
    fontFamily: String(input.style?.fontFamily || "Arial"),
    fontSize: Number(input.style?.fontSize) || 7,
    yOffset: Number.isFinite(Number(input.style?.yOffset)) ? Number(input.style.yOffset) : 75,
    highlightTriggerWords: String(input.style?.highlightTriggerWords || ""),
  };
  const fill = parseColor(style.textColor) || { rgb: [1, 1, 1] as RGB, alpha: 1 };
  const highlight = parseColor(style.highlightColor) || fill;
  const stroke = parseColor(style.outlineColor);
  const bg = parseColor(style.backgroundColor);
  const shadow = parseColor(style.shadowColor);

  const captions = input.captions
    .filter((c) => c.text.trim() && c.end > c.start)
    .map((c) => ({
      // AE uses \r for line breaks inside text layers
      t: applyTextCase(c.text.trim(), style.textCase).replace(/\r\n|[\n\u2028\u2029]/g, "\r"),
      // Layer label: single line, no characters that need escaping inside
      // the expression strings that reference the layer by name.
      n: applyTextCase(c.text.trim(), style.textCase)
        .replace(/[\r\n\u2028\u2029"\\]+/g, " ")
        .replace(/\s+/g, " ")
        .slice(0, 24),
      s: Math.max(0, Math.round(c.start * 1000) / 1000),
      e: Math.round(c.end * 1000) / 1000,
      h: isHighlighted(c.text, style.highlightTriggerWords) ? 1 : 0,
    }));

  const cfg = {
    compName: (input.projectName || "Captions").slice(0, 60),
    width: Math.max(16, Math.round(input.width)),
    height: Math.max(16, Math.round(input.height)),
    fps: input.fps > 0 ? input.fps : 30,
    duration: Math.max(1, input.duration, ...captions.map((c) => c.e)),
    fonts: resolveFonts(style.fontFamily, style.isBold, style.isItalic),
    fontSizePct: style.fontSize,
    fill: fill.rgb,
    highlight: highlight.rgb,
    stroke: stroke && style.outlineWidth > 0 ? stroke.rgb : null,
    strokeFactor: style.outlineWidth,
    bg: bg && style.backgroundOpacity > 0 ? bg.rgb : null,
    bgOpacity: Math.round(style.backgroundOpacity * (bg?.alpha ?? 1) * 100),
    bgPadX: style.backgroundPaddingX,
    bgPadY: style.backgroundPaddingY,
    bgRadius: style.backgroundCornerRadius,
    shadow: shadow && (style.shadowBlur > 0 || style.shadowOffsetX || style.shadowOffsetY) ? shadow.rgb : null,
    shadowOpacity: Math.round((shadow?.alpha ?? 1) * 100),
    shadowBlur: style.shadowBlur,
    shadowX: style.shadowOffsetX,
    shadowY: style.shadowOffsetY,
    tracking: Math.round((style.letterSpacing || 0) * 20),
    align: style.textAlignment || "center",
    xOffsetPct: style.xOffset || 0,
    yPct: style.yOffset,
    rotation: style.rotation || 0,
    opacity: Math.round((style.textOpacity ?? 1) * 100),
    anim: style.animationType || "none",
    animDur: Math.max(0.05, style.animationDuration || 0.2),
    exit: !!style.exitTransition,
    silent: !!input.silent,
  };

  return `/*
 * Caption Studio Pro — After Effects caption import
 * Generated ${new Date().toISOString()}
 * ${captions.length} caption layers · style: ${style.name.replace(/\*\/|[\r\n\u2028\u2029]/g, " ")}
 *
 * HOW TO USE
 *   1. Open your project in After Effects (CC 2018 or newer).
 *   2. (Optional) Open the composition that contains your video.
 *   3. File > Scripts > Run Script File... and choose this file.
 *
 * Every caption becomes a native text layer you can restyle, retime and
 * animate. Missing fonts fall back to Arial.
 */
(function () {
  var CFG = ${toES3Literal(cfg)};
  var CAPS = ${toES3Literal(captions)};

  if (typeof app === "undefined" || !app.project) {
    if (!CFG.silent) alert("Please run this script from Adobe After Effects (File > Scripts > Run Script File).");
    return "error:Not running inside After Effects.";
  }

  app.beginUndoGroup("Caption Studio Pro — Import Captions");
  try {
    var comp = app.project.activeItem;
    if (!(comp && comp instanceof CompItem)) {
      comp = app.project.items.addComp(CFG.compName, CFG.width, CFG.height, 1, CFG.duration, CFG.fps);
      comp.openInViewer();
    } else if (comp.duration < CFG.duration) {
      comp.duration = CFG.duration;
    }

    var W = comp.width, H = comp.height;
    var px = H / 640; // preview-pixel -> comp-pixel scale for shadows/offsets
    var fontPx = Math.max(8, H * CFG.fontSizePct / 100);
    var baseX = CFG.align === "left" ? W * 0.1 : (CFG.align === "right" ? W * 0.9 : W / 2);
    baseX += W * CFG.xOffsetPct / 100;
    var baseY = H * CFG.yPct / 100;
    var justify = CFG.align === "left" ? ParagraphJustification.LEFT_JUSTIFY
      : (CFG.align === "right" ? ParagraphJustification.RIGHT_JUSTIFY : ParagraphJustification.CENTER_JUSTIFY);

    function ease(prop) {
      try {
        for (var k = 1; k <= prop.numKeys; k++) {
          var dims = 1;
          if (prop.propertyValueType === PropertyValueType.TwoD) dims = 2;
          if (prop.propertyValueType === PropertyValueType.ThreeD) dims = 3;
          var arr = [];
          for (var d = 0; d < dims; d++) arr.push(new KeyframeEase(0, 66));
          prop.setTemporalEaseAtKey(k, arr, arr);
        }
      } catch (e) {}
    }

    function setFont(doc) {
      for (var i = 0; i < CFG.fonts.length; i++) {
        try { doc.font = CFG.fonts[i]; return; } catch (e) {}
      }
    }

    function pad(n) { n = String(n); while (n.length < 3) n = "0" + n; return n; }

    for (var i = CAPS.length - 1; i >= 0; i--) {
      var c = CAPS[i];
      var name = "CAP " + pad(i + 1) + " \\u00B7 " + c.n;
      var layer = comp.layers.addText(c.t);
      layer.name = name;

      var srcProp = layer.property("ADBE Text Properties").property("ADBE Text Document");
      var doc = srcProp.value;
      doc.resetCharStyle();
      setFont(doc);
      doc.fontSize = fontPx;
      doc.fillColor = c.h ? CFG.highlight : CFG.fill;
      doc.applyFill = true;
      if (CFG.stroke) {
        doc.applyStroke = true;
        doc.strokeColor = CFG.stroke;
        doc.strokeWidth = Math.max(0.5, fontPx * CFG.strokeFactor);
        doc.strokeOverFill = false;
      } else {
        doc.applyStroke = false;
      }
      doc.tracking = CFG.tracking;
      doc.justification = justify;
      srcProp.setValue(doc);

      // Anchor at the visual center of the text so scale/rotate feel natural.
      var r = layer.sourceRectAtTime(0, false);
      layer.property("ADBE Transform Group").property("ADBE Anchor Point").setValue([r.left + r.width / 2, r.top + r.height / 2]);

      layer.inPoint = c.s;
      layer.outPoint = Math.max(c.s + comp.frameDuration, c.e);

      var tr = layer.property("ADBE Transform Group");
      var pos = tr.property("ADBE Position");
      var scl = tr.property("ADBE Scale");
      var rot = tr.property("ADBE Rotate Z");
      var opa = tr.property("ADBE Opacity");
      pos.setValue([baseX, baseY]);
      rot.setValue(CFG.rotation);
      opa.setValue(CFG.opacity);

      var t0 = c.s, d = Math.min(CFG.animDur, (c.e - c.s) * 0.6), t1 = t0 + d;
      switch (CFG.anim) {
        case "pop":
        case "kinetic-zoom":
        case "pulse-glow":
          var peak = CFG.anim === "kinetic-zoom" ? 145 : 115;
          scl.setValueAtTime(t0, [60, 60]);
          scl.setValueAtTime(t0 + d * 0.6, [peak, peak]);
          scl.setValueAtTime(t1, [100, 100]);
          ease(scl);
          break;
        case "bounce":
          pos.setValueAtTime(t0, [baseX, baseY - H * 0.06]);
          pos.setValueAtTime(t0 + d * 0.5, [baseX, baseY + H * 0.01]);
          pos.setValueAtTime(t0 + d * 0.75, [baseX, baseY - H * 0.008]);
          pos.setValueAtTime(t1, [baseX, baseY]);
          break;
        case "slide-up":
        case "slide-down":
          var dy = (CFG.anim === "slide-up" ? 1 : -1) * H * 0.04;
          pos.setValueAtTime(t0, [baseX, baseY + dy]);
          pos.setValueAtTime(t1, [baseX, baseY]);
          opa.setValueAtTime(t0, 0);
          opa.setValueAtTime(t1, CFG.opacity);
          ease(pos);
          break;
        case "fade-scale":
          scl.setValueAtTime(t0, [85, 85]);
          scl.setValueAtTime(t1, [100, 100]);
          opa.setValueAtTime(t0, 0);
          opa.setValueAtTime(t1, CFG.opacity);
          ease(scl);
          break;
        case "blur-reveal":
          var blur = layer.property("ADBE Effect Parade").addProperty("ADBE Gaussian Blur 2");
          var amt = blur.property("ADBE Gaussian Blur 2-0001");
          amt.setValueAtTime(t0, 30);
          amt.setValueAtTime(t1, 0);
          opa.setValueAtTime(t0, 0);
          opa.setValueAtTime(t1, CFG.opacity);
          ease(amt);
          break;
        case "whip-pan":
          pos.setValueAtTime(t0, [baseX - W * 0.22, baseY]);
          pos.setValueAtTime(t1, [baseX, baseY]);
          ease(pos);
          break;
        case "swing":
          rot.setValueAtTime(t0, CFG.rotation - 14);
          rot.setValueAtTime(t0 + d * 0.55, CFG.rotation + 5);
          rot.setValueAtTime(t1, CFG.rotation);
          ease(rot);
          break;
        case "typewriter":
          var animator = layer.property("ADBE Text Properties").property("ADBE Text Animators").addProperty("ADBE Text Animator");
          animator.property("ADBE Text Animator Properties").addProperty("ADBE Text Opacity").setValue(0);
          var sel = animator.property("ADBE Text Selectors").addProperty("ADBE Text Selector");
          var st = sel.property("ADBE Text Percent Start");
          st.setValueAtTime(t0, 0);
          st.setValueAtTime(Math.min(c.e, t0 + Math.max(d, c.t.length * 0.035)), 100);
          break;
      }

      if (CFG.exit && c.e - c.s > 0.25) {
        var xo = Math.min(0.12, (c.e - c.s) / 4);
        opa.setValueAtTime(c.e - xo, CFG.opacity);
        opa.setValueAtTime(c.e, 0);
      }

      if (CFG.shadow) {
        var ds = layer.property("ADBE Effect Parade").addProperty("ADBE Drop Shadow");
        ds.property("ADBE Drop Shadow-0001").setValue(CFG.shadow);
        try { ds.property("ADBE Drop Shadow-0002").setValue(CFG.shadowOpacity * 2.55); } catch (e) {}
        var dist = Math.sqrt(CFG.shadowX * CFG.shadowX + CFG.shadowY * CFG.shadowY) * px;
        var dir = Math.atan2(CFG.shadowX, -CFG.shadowY) * 180 / Math.PI;
        ds.property("ADBE Drop Shadow-0003").setValue(dist > 0 ? dir : 180);
        ds.property("ADBE Drop Shadow-0004").setValue(dist);
        ds.property("ADBE Drop Shadow-0005").setValue(CFG.shadowBlur * px);
      }

      if (CFG.bg) {
        var box = comp.layers.addShape();
        box.name = name + " \\u00B7 bg";
        box.moveAfter(layer);
        box.inPoint = layer.inPoint;
        box.outPoint = layer.outPoint;
        var grp = box.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
        var vecs = grp.property("ADBE Vectors Group");
        var rect = vecs.addProperty("ADBE Vector Shape - Rect");
        var ref = 'thisComp.layer("' + name + '")';
        rect.property("ADBE Vector Rect Size").expression =
          "var l=" + ref + ";var r=l.sourceRectAtTime(time,false);var s=l.transform.scale/100;" +
          "[(r.width+" + (fontPx * CFG.bgPadX * 2) + ")*s[0],(r.height+" + (fontPx * CFG.bgPadY * 2) + ")*s[1]]";
        rect.property("ADBE Vector Rect Position").expression =
          "var l=" + ref + ";var r=l.sourceRectAtTime(time,false);l.toComp([r.left+r.width/2,r.top+r.height/2])";
        rect.property("ADBE Vector Rect Roundness").setValue(fontPx * CFG.bgRadius);
        var fillP = vecs.addProperty("ADBE Vector Graphic - Fill");
        fillP.property("ADBE Vector Fill Color").setValue(CFG.bg);
        fillP.property("ADBE Vector Fill Opacity").setValue(CFG.bgOpacity);
        var btr = box.property("ADBE Transform Group");
        btr.property("ADBE Anchor Point").setValue([0, 0]);
        btr.property("ADBE Position").setValue([0, 0]);
        btr.property("ADBE Opacity").expression = ref + ".transform.opacity";
      }
    }

    if (!CFG.silent) alert("Caption Studio Pro: imported " + CAPS.length + " caption layers into \\"" + comp.name + "\\".");
    return "ok:" + CAPS.length;
  } catch (err) {
    var why = err.toString() + (err.line ? " (line " + err.line + ")" : "");
    if (!CFG.silent) alert("Caption import failed: " + why);
    return "error:" + why;
  } finally {
    app.endUndoGroup();
  }
})();
`;
}
