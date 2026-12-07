/*
 * Caption Studio Pro — After Effects host script (ExtendScript / ES3).
 * Called from the panel via CSInterface.evalScript. Every function returns
 * a JSON string so the panel can parse it.
 */

function csp_str(s) {
  s = String(s);
  var out = '"';
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i), code = s.charCodeAt(i);
    if (c === '"' || c === "\\") out += "\\" + c;
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else if (code < 32 || code === 0x2028 || code === 0x2029) {
      var h = code.toString(16);
      while (h.length < 4) h = "0" + h;
      out += "\\u" + h;
    } else out += c;
  }
  return out + '"';
}

/** Minimal JSON serializer (older ExtendScript has no JSON object). */
function csp_json(o) {
  if (o === null || o === undefined) return "null";
  if (typeof o === "number") return isFinite(o) ? String(o) : "null";
  if (typeof o === "boolean") return o ? "true" : "false";
  if (typeof o === "string") return csp_str(o);
  if (o instanceof Array) {
    var a = [];
    for (var i = 0; i < o.length; i++) a.push(csp_json(o[i]));
    return "[" + a.join(",") + "]";
  }
  var parts = [];
  for (var k in o) if (o.hasOwnProperty(k)) parts.push(csp_str(k) + ":" + csp_json(o[k]));
  return "{" + parts.join(",") + "}";
}

function csp_activeComp() {
  var c = app.project ? app.project.activeItem : null;
  return c && c instanceof CompItem ? c : null;
}

function csp_getCompInfo() {
  try {
    var c = csp_activeComp();
    if (!c) return csp_json({ ok: false, error: "Open or select a composition first." });
    var audioLayers = 0;
    for (var i = 1; i <= c.numLayers; i++) {
      var l = c.layer(i);
      if (l.hasAudio && l.audioEnabled) audioLayers++;
    }
    return csp_json({
      ok: true,
      name: c.name,
      width: c.width,
      height: c.height,
      duration: c.duration,
      fps: c.frameRate,
      audioLayers: audioLayers
    });
  } catch (e) {
    return csp_json({ ok: false, error: e.toString() });
  }
}

/** Picks an audio-only output module template, preferring WAV. */
function csp_pickTemplate(templates) {
  var i, t;
  for (i = 0; i < templates.length; i++) {
    t = templates[i];
    if (/wav/i.test(t) && !/video|h\.?264|mov|avi/i.test(t)) return t;
  }
  for (i = 0; i < templates.length; i++) {
    t = templates[i];
    if (/aif/i.test(t) && !/video|mov|avi|dv/i.test(t)) return t;
  }
  return null;
}

/**
 * Renders the active comp's mixed audio to a temp file and returns its path.
 * Other queued render items are paused for the duration and restored after.
 */
function csp_renderAudio() {
  var c = csp_activeComp();
  if (!c) return csp_json({ ok: false, error: "Open or select a composition first." });

  var hasAudio = false;
  for (var i = 1; i <= c.numLayers; i++) {
    if (c.layer(i).hasAudio && c.layer(i).audioEnabled) { hasAudio = true; break; }
  }
  if (!hasAudio) return csp_json({ ok: false, error: "This composition has no audible layers." });

  var rq = app.project.renderQueue;
  var paused = [];
  var item = null;
  var result;
  app.beginSuppressDialogs();
  try {
    for (i = 1; i <= rq.numItems; i++) {
      var it = rq.item(i);
      if (it.render) { it.render = false; paused.push(it); }
    }

    item = rq.items.add(c);
    item.timeSpanStart = 0;
    item.timeSpanDuration = c.duration;
    var om = item.outputModule(1);
    var ext = ".wav";
    var tpl = csp_pickTemplate(om.templates);
    if (tpl) {
      om.applyTemplate(tpl);
      if (/aif/i.test(tpl)) ext = ".aif";
    } else {
      try {
        om.setSettings({ "Format": "WAV", "Output Audio": "On", "Video Output": false });
      } catch (e1) {
        throw new Error("No audio output template found. In Edit > Templates > Output Module, create one named \"WAV\" with audio only.");
      }
    }

    var base = Folder.temp.fsName + "/csp_audio_" + new Date().getTime();
    om.file = new File(base + ext);
    var expected = om.file;
    rq.render();

    var out = expected && expected.exists ? expected : null;
    if (!out) {
      // AE can adjust the extension; look for any file with our base name.
      var found = Folder.temp.getFiles("csp_audio_*");
      for (i = 0; i < found.length; i++) {
        if (found[i].fsName.indexOf(base) === 0) { out = found[i]; break; }
      }
    }
    if (!out) throw new Error("After Effects didn't produce an audio file.");
    result = csp_json({ ok: true, path: out.fsName });
  } catch (e) {
    result = csp_json({ ok: false, error: e.message || e.toString() });
  } finally {
    try { if (item) item.remove(); } catch (e2) {}
    for (i = 0; i < paused.length; i++) {
      try { paused[i].render = true; } catch (e3) {}
    }
    app.endSuppressDialogs(false);
  }
  return result;
}

function csp_deleteFile(path) {
  try {
    var f = new File(path);
    if (f.exists) f.remove();
  } catch (e) {}
  return csp_json({ ok: true });
}
