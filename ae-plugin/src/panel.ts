/**
 * Caption Studio Pro — After Effects panel (CEP).
 *
 * Flow: render the active comp's audio (host.jsx) → read it with Node →
 * resample to 16 kHz → transcribe on the Caption Studio server (Whisper or
 * Gemini) → review/edit → generate the caption-layer script on the server
 * (Pro) → run it inside After Effects.
 */
import { DEFAULT_PRESETS } from "../../src/constants/presets";
import { TARGET_LANGUAGES } from "../../src/constants/languages";
import { SPOKEN_LANGUAGES } from "../../src/lib/spokenLanguages";
import type { PresetStyle } from "../../src/types";
import { decodeAudioFile, encodeWav16, resample, toBase64 } from "./audio";

declare const __DEFAULT_SERVER_URL__: string;

type Caption = { text: string; start: number; end: number };

const ANIMATIONS: [PresetStyle["animationType"], string][] = [
  ["pop", "Spring Pop"],
  ["bounce", "Bounce Drop"],
  ["slide-up", "Smooth Rise"],
  ["slide-down", "Slide Down"],
  ["fade-scale", "Dissolve Scale"],
  ["blur-reveal", "Blur Reveal"],
  ["pulse-glow", "Luminous Pulse"],
  ["kinetic-zoom", "Kinetic Snap"],
  ["typewriter", "Typewriter"],
  ["whip-pan", "Whip Pan"],
  ["swing", "Pendulum Swing"],
  ["none", "Direct Cut"],
];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- Environment bridges ----------

const w = window as any;

function evalHost(script: string): Promise<string> {
  const cep = w.__adobe_cep__;
  if (!cep) return Promise.reject(new Error("This panel must run inside After Effects."));
  return new Promise((resolve, reject) =>
    cep.evalScript(script, (result: string) => {
      if (result === "EvalScript error.") reject(new Error("After Effects reported a script error."));
      else resolve(result);
    })
  );
}

async function hostJson<T = any>(fn: string): Promise<T> {
  const raw = await evalHost(fn);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Unexpected reply from After Effects: ${String(raw).slice(0, 120)}`);
  }
}

function nodeRequire(mod: string): any {
  const req = w.cep_node?.require || w.require;
  if (!req) throw new Error("Node.js is not enabled for this panel (check the manifest).");
  return req(mod);
}

function openUrl(url: string) {
  if (w.cep?.util?.openURLInDefaultBrowser) w.cep.util.openURLInDefaultBrowser(url);
  else window.open(url, "_blank");
}

// ---------- Settings ----------

const store = {
  get: (k: string, d = "") => localStorage.getItem(`csp.ae.${k}`) ?? d,
  set: (k: string, v: string) => localStorage.setItem(`csp.ae.${k}`, v),
};

function serverUrl() {
  return store.get("server", __DEFAULT_SERVER_URL__).replace(/\/+$/, "");
}

function clientId() {
  let id = store.get("clientId");
  if (!id) {
    id = "ae-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    store.set("clientId", id);
  }
  return id;
}

function headers(json = false): Record<string, string> {
  const h: Record<string, string> = { "X-Client-Id": clientId() };
  const key = store.get("license");
  if (key) h["X-License-Key"] = key;
  if (json) h["Content-Type"] = "application/json";
  return h;
}

async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(serverUrl() + path, init);
  } catch {
    throw new Error(`Can't reach ${serverUrl()}. Check the server URL under Account & server.`);
  }
  const type = res.headers.get("content-type") || "";
  const body = type.includes("json") ? await res.json().catch(() => ({})) : await res.text();
  if (!res.ok) {
    const err = new Error((body as any)?.error || `Server error (${res.status})`) as Error & { code?: string };
    err.code = (body as any)?.code;
    throw err;
  }
  return body as T;
}

// ---------- State ----------

let account: any = null;
let config: any = null;
let comp: { name: string; width: number; height: number; duration: number; fps: number; audioLayers: number } | null = null;
let captions: Caption[] = [];
let busy = false;

function setStatus(el: string, msg: string, kind: "" | "error" | "ok" = "") {
  const node = $(el);
  node.textContent = msg;
  node.className = "hint" + (kind ? " " + kind : "");
}

function setBusy(on: boolean) {
  busy = on;
  $("progress").hidden = !on;
  ($("transcribe") as HTMLButtonElement).disabled = on;
  ($("create") as HTMLButtonElement).disabled = on || captions.length === 0;
}

const fmt = (t: number) => {
  const m = Math.floor(t / 60);
  const s = (t % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
};

// ---------- Account ----------

async function refreshAccount() {
  const badge = $("plan-badge");
  try {
    [config, account] = await Promise.all([api("/api/config"), api("/api/me", { headers: headers() })]);
    const u = account.usage;
    const isPro = account.plan.id === "pro";
    badge.textContent = `${isPro ? "Pro" : "Free"} · ${u.used}/${u.limit}${u.unit === "minutes" ? " min" : " today"}`;
    badge.className = "badge" + (isPro ? " pro" : "");
    setStatus("account-msg", account.licenseError || (isPro ? "Pro license active." : "Free plan: transcription only. Creating layers needs Pro."), account.licenseError ? "error" : isPro ? "ok" : "");

    const gem = document.querySelector<HTMLInputElement>('input[name=engine][value=gemini]')!;
    gem.disabled = !config.cloudTranscription;
    $("gemini-off").hidden = !!config.cloudTranscription;
    if (!config.cloudTranscription && gem.checked) {
      document.querySelector<HTMLInputElement>('input[name=engine][value=whisper]')!.checked = true;
      syncEngine();
    }
  } catch (e: any) {
    badge.textContent = "Offline";
    badge.className = "badge";
    setStatus("account-msg", e.message, "error");
    ($("account") as HTMLDetailsElement).open = true;
  }
}

// ---------- Composition ----------

async function refreshComp() {
  try {
    const info = await hostJson("csp_getCompInfo()");
    if (!info.ok) {
      comp = null;
      setStatus("comp-info", info.error, "error");
      return;
    }
    comp = info;
    setStatus(
      "comp-info",
      `${info.name} · ${info.width}×${info.height} · ${info.duration.toFixed(1)}s · ${info.audioLayers} audio layer${info.audioLayers === 1 ? "" : "s"}`,
      info.audioLayers ? "" : "error"
    );
  } catch (e: any) {
    comp = null;
    setStatus("comp-info", e.message, "error");
  }
}

// ---------- Transcription ----------

function engine(): "whisper" | "gemini" {
  return (document.querySelector<HTMLInputElement>("input[name=engine]:checked")?.value as any) || "whisper";
}

function syncEngine() {
  const e = engine();
  $("whisper-opts").hidden = e !== "whisper";
  $("gemini-opts").hidden = e !== "gemini";
  store.set("engine", e);
}

async function transcribe() {
  if (busy) return;
  setBusy(true);
  setStatus("status", "Rendering comp audio in After Effects…");
  let audioPath: string | null = null;
  try {
    await refreshComp();
    if (!comp) throw new Error("Open or select a composition first.");

    const rendered = await hostJson("csp_renderAudio()");
    if (!rendered.ok) throw new Error(rendered.error);
    audioPath = rendered.path;

    setStatus("status", "Preparing audio…");
    const fs = nodeRequire("fs");
    const file: Uint8Array = fs.readFileSync(audioPath);
    const decoded = decodeAudioFile(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
    const pcm = resample(decoded.samples, decoded.sampleRate, 16000);
    const audio = toBase64(encodeWav16(pcm, 16000));

    const e = engine();
    setStatus("status", e === "whisper" ? "Transcribing with Whisper…" : "Transcribing with Gemini…");
    const body =
      e === "whisper"
        ? {
            engine: "whisper",
            audio,
            mimeType: "audio/wav",
            whisperModel: ($("whisper-model") as HTMLSelectElement).value,
            language: ($("spoken-language") as HTMLSelectElement).value,
            translate: ($("translate-en") as HTMLInputElement).checked,
            maxWords: Number(($("max-words") as HTMLSelectElement).value),
          }
        : {
            engine: "gemini",
            audio,
            mimeType: "audio/wav",
            targetLanguage: ($("target-language") as HTMLSelectElement).value,
            promptContext: `Split into captions of at most ${($("max-words") as HTMLSelectElement).value} words.`,
          };
    const res = await api<{ transcript: Caption[]; language?: string }>("/api/transcribe", {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify(body),
    });
    captions = res.transcript.map((c) => ({ text: c.text, start: Number(c.start), end: Number(c.end) }));
    renderCaptions();
    const lang = res.language ? SPOKEN_LANGUAGES.find((l) => l.code === res.language)?.name ?? res.language : null;
    setStatus("status", `Done: ${captions.length} captions${lang ? ` · detected ${lang}` : ""}.`, "ok");
  } catch (err: any) {
    setStatus("status", err.message || String(err), "error");
    if (["quota_exceeded", "pro_required", "clip_too_long"].includes(err.code)) ($("account") as HTMLDetailsElement).open = true;
  } finally {
    if (audioPath) {
      try {
        nodeRequire("fs").unlinkSync(audioPath);
      } catch {
        evalHost(`csp_deleteFile(${JSON.stringify(audioPath)})`).catch(() => {});
      }
    }
    setBusy(false);
    refreshAccount();
  }
}

function renderCaptions() {
  const list = $("captions");
  list.innerHTML = "";
  captions.forEach((c, i) => {
    const row = document.createElement("div");
    row.className = "cap";
    const time = document.createElement("time");
    time.textContent = fmt(c.start);
    time.title = `${fmt(c.start)} → ${fmt(c.end)}`;
    const input = document.createElement("input");
    input.value = c.text;
    input.setAttribute("aria-label", `Caption ${i + 1}`);
    input.addEventListener("input", () => (captions[i].text = input.value));
    const del = document.createElement("button");
    del.textContent = "×";
    del.title = "Remove caption";
    del.addEventListener("click", () => {
      captions.splice(i, 1);
      renderCaptions();
    });
    row.append(time, input, del);
    list.append(row);
  });
  $("captions-card").hidden = captions.length === 0;
  $("caption-count").textContent = `${captions.length} captions`;
  ($("create") as HTMLButtonElement).disabled = busy || captions.length === 0;
}

// ---------- Create layers ----------

function currentStyle(): PresetStyle {
  const preset = DEFAULT_PRESETS.find((p) => p.id === ($("preset") as HTMLSelectElement).value) || DEFAULT_PRESETS[0];
  const textCase = ($("text-case") as HTMLSelectElement).value;
  return {
    ...preset,
    animationType: ($("animation") as HTMLSelectElement).value as PresetStyle["animationType"],
    yOffset: Number(($("y-offset") as HTMLInputElement).value),
    ...(textCase ? { textCase: textCase as PresetStyle["textCase"] } : {}),
  };
}

async function createLayers() {
  if (busy || !captions.length) return;
  setBusy(true);
  setStatus("create-msg", "Building caption layers…");
  try {
    await refreshComp();
    if (!comp) throw new Error("Open or select a composition first.");
    const script = await api<string>("/api/export/after-effects", {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({
        captions: captions.filter((c) => c.text.trim()),
        style: currentStyle(),
        width: comp.width,
        height: comp.height,
        fps: comp.fps,
        duration: comp.duration,
        projectName: comp.name,
        silent: true,
      }),
    });
    const result = await evalHost(script);
    if (result.startsWith("ok:")) {
      setStatus("create-msg", `Added ${result.slice(3)} caption layers to "${comp.name}".`, "ok");
    } else {
      throw new Error(result.replace(/^error:/, "") || "After Effects didn't create the layers.");
    }
  } catch (err: any) {
    const msg = err.code === "pro_required" ? "Creating caption layers needs a Pro license. Add your key under Account & server." : err.message;
    setStatus("create-msg", msg, "error");
    if (err.code === "pro_required") ($("account") as HTMLDetailsElement).open = true;
  } finally {
    setBusy(false);
  }
}

// ---------- Init ----------

function fillSelect(id: string, options: [string, string][], value?: string) {
  const sel = $(id) as HTMLSelectElement;
  sel.innerHTML = "";
  for (const [v, label] of options) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    sel.append(o);
  }
  if (value !== undefined && options.some(([v]) => v === value)) sel.value = value;
}

function persist(id: string, key: string) {
  const el = $(id) as HTMLInputElement | HTMLSelectElement;
  el.addEventListener("change", () => store.set(key, el.type === "checkbox" ? String((el as HTMLInputElement).checked) : el.value));
}

function init() {
  fillSelect("spoken-language", SPOKEN_LANGUAGES.map((l) => [l.code, l.name]), store.get("spokenLanguage", "auto"));
  fillSelect(
    "target-language",
    TARGET_LANGUAGES.map((l) => [l.code, l.code === "original" ? "Original (as spoken)" : l.name]),
    store.get("targetLanguage", "original")
  );
  fillSelect("preset", DEFAULT_PRESETS.map((p) => [p.id, p.name]), store.get("preset", DEFAULT_PRESETS[0].id));
  const applyPresetDefaults = () => {
    const p = DEFAULT_PRESETS.find((x) => x.id === ($("preset") as HTMLSelectElement).value) || DEFAULT_PRESETS[0];
    fillSelect("animation", ANIMATIONS.map(([v, l]) => [v, l]), p.animationType);
    ($("y-offset") as HTMLInputElement).value = String(p.yOffset);
  };
  applyPresetDefaults();
  $("preset").addEventListener("change", applyPresetDefaults);

  ($("whisper-model") as HTMLSelectElement).value = store.get("whisperModel", "base");
  ($("max-words") as HTMLSelectElement).value = store.get("maxWords", "2");
  const eng = store.get("engine", "whisper");
  const radio = document.querySelector<HTMLInputElement>(`input[name=engine][value=${eng}]`);
  if (radio) radio.checked = true;
  syncEngine();
  document.querySelectorAll("input[name=engine]").forEach((r) => r.addEventListener("change", syncEngine));

  persist("spoken-language", "spokenLanguage");
  persist("target-language", "targetLanguage");
  persist("preset", "preset");
  persist("whisper-model", "whisperModel");
  persist("max-words", "maxWords");

  ($("server-url") as HTMLInputElement).value = serverUrl();
  ($("license-key") as HTMLInputElement).value = store.get("license");
  $("save-account").addEventListener("click", () => {
    store.set("server", ($("server-url") as HTMLInputElement).value.trim());
    store.set("license", ($("license-key") as HTMLInputElement).value.trim().toUpperCase());
    refreshAccount();
  });
  $("buy").addEventListener("click", () => openUrl(serverUrl() + "/#pricing"));
  $("plan-badge").addEventListener("click", () => (($("account") as HTMLDetailsElement).open = true));
  $("refresh-comp").addEventListener("click", refreshComp);
  $("transcribe").addEventListener("click", transcribe);
  $("create").addEventListener("click", createLayers);

  refreshAccount();
  refreshComp();
}

init();
