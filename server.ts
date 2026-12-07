import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";
import crypto from "crypto";
import {
  assertCanTranscribe,
  getPlans,
  QuotaError,
  reserveTranscription,
  resolveEntitlement,
  usageSummary,
} from "./server/plans";
import { getLicense, pruneUsage, flush } from "./server/store";
import {
  claimCheckoutSession,
  createCheckoutSession,
  handleWebhookEvent,
  stripeEnabled,
  verifyWebhook,
} from "./server/stripe";
import { generateAfterEffectsScript } from "./shared/afterEffects";
import { wavDurationSeconds } from "./server/wav";
import { transcribeOnServer, wavToFloat32 } from "./server/whisper";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Respect X-Forwarded-For when deployed behind a proxy / load balancer so
// free-tier metering keys on the real client IP.
if (process.env.TRUST_PROXY) {
  app.set("trust proxy", process.env.TRUST_PROXY === "true" ? true : process.env.TRUST_PROXY);
}

function appUrl(req: express.Request) {
  return (process.env.APP_URL && !process.env.APP_URL.startsWith("MY_")
    ? process.env.APP_URL
    : `${req.protocol}://${req.get("host")}`
  ).replace(/\/$/, "");
}

// CORS for the API so the After Effects panel (which runs from a local
// file:// origin) can call it. Auth is via headers, never cookies, so a
// wildcard origin doesn't expose anything.
app.use("/api", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-License-Key, X-Client-Id");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function serverWhisperEnabled() {
  return process.env.SERVER_WHISPER !== "false";
}

// Stripe webhooks need the raw body for signature verification, so this
// route is registered BEFORE the JSON body parser.
app.post("/api/billing/webhook", express.raw({ type: "application/json", limit: "1mb" }), (req, res) => {
  try {
    const event = verifyWebhook(req.body as Buffer, req.header("stripe-signature"));
    handleWebhookEvent(event);
    res.json({ received: true });
  } catch (err: any) {
    console.warn("Webhook rejected:", err.message);
    res.status(400).json({ error: err.message });
  }
});

// 16kHz mono 16-bit WAV ≈ 1.9MB/min; 15 min base64-encoded ≈ 39MB.
app.use(express.json({ limit: "60mb" }));
app.use(express.urlencoded({ limit: "1mb", extended: true }));

function cloudTranscriptionEnabled() {
  const k = process.env.GEMINI_API_KEY;
  return Boolean(k && !k.startsWith("MY_"));
}

// Shared Gemini Client Helper (Lazy Initialized to prevent startup crashes)
let aiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (aiClient) return aiClient;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY environment variable is required. Please set it in Settings > Secrets.");
  }

  aiClient = new GoogleGenAI({
    apiKey: apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  return aiClient;
}

// API Route for Audio Transcription using Gemini 3.5 Flash
app.post("/api/transcribe", async (req, res) => {
  let refund: (() => void) | null = null;
  try {
    const { audio, mimeType, promptContext, targetLanguage } = req.body;
    // "gemini" (cloud, default) or "whisper" (runs on this server; used by the AE plugin)
    const engine = req.body.engine === "whisper" ? "whisper" : "gemini";

    if (engine === "whisper" && !serverWhisperEnabled()) {
      return res.status(503).json({ error: "Server-side Whisper is disabled on this server.", code: "whisper_unavailable" });
    }
    if (engine === "gemini" && !cloudTranscriptionEnabled()) {
      return res.status(503).json({
        error: "Cloud transcription isn't configured on this server. Use the on-device engine instead.",
        code: "cloud_unavailable",
      });
    }
    if (!audio || typeof audio !== "string") {
      return res.status(400).json({ error: "No audio data provided." });
    }

    let resolvedMimeType = mimeType || "audio/wav";
    // Sanitize MIME type (remove charset if appended)
    if (resolvedMimeType.includes(";")) {
      resolvedMimeType = resolvedMimeType.split(";")[0].trim();
    }
    if (resolvedMimeType !== "audio/wav") {
      return res.status(400).json({ error: "Audio must be uploaded as 16-bit PCM WAV." });
    }

    // Server-side metering: the duration comes from the WAV header itself,
    // so the client can't under-report it.
    const padding = audio.endsWith("==") ? 2 : audio.endsWith("=") ? 1 : 0;
    const decodedBytes = Math.floor((audio.length * 3) / 4) - padding;
    const audioSeconds = wavDurationSeconds(Buffer.from(audio.slice(0, 200), "base64"), decodedBytes);
    if (audioSeconds === null) {
      return res.status(400).json({ error: "Could not read the audio track. Please try a different file." });
    }

    const entitlement = resolveEntitlement(req);
    const wantsTranslation =
      engine === "whisper"
        ? req.body.translate === true
        : Boolean(targetLanguage) &&
          targetLanguage !== "original" &&
          targetLanguage !== "Original Spoken Language";
    assertCanTranscribe(entitlement, audioSeconds, { translating: wantsTranslation });
    refund = reserveTranscription(entitlement, audioSeconds);

    if (engine === "whisper") {
      const model = ["tiny", "base", "small"].includes(req.body.whisperModel) ? req.body.whisperModel : "base";
      const maxWords = Math.min(4, Math.max(1, Number(req.body.maxWords) || 2));
      const language = typeof req.body.language === "string" ? req.body.language.slice(0, 8) : "auto";
      const result = await transcribeOnServer(wavToFloat32(Buffer.from(audio, "base64")), {
        model,
        language,
        translate: wantsTranslation,
        maxWords,
      });
      refund = null;
      return res.json({ transcript: result.captions, language: result.language, usage: usageSummary(entitlement) });
    }

    // Free plan uses the default phrasing; custom instructions are a Pro perk.
    const effectivePrompt = entitlement.plan.customPrompt
      ? String(promptContext || "").slice(0, 1000)
      : "";

    const ai = getGeminiClient();

    const audioPart = {
      inlineData: {
        mimeType: resolvedMimeType,
        data: audio,
      },
    };

    const isTranslation =
      targetLanguage &&
      targetLanguage !== "original" &&
      targetLanguage !== "Original Spoken Language";

    const languageDirective = isTranslation
      ? `
*** AUDIO TRANSLATION REQUIRED ***
TARGET LANGUAGE: "${targetLanguage}"
You MUST translate all spoken speech in the audio into ${targetLanguage}.
- Every word or phrase in the resulting "text" attribute MUST be translated into ${targetLanguage}.
- Do NOT output the source language text; output only the translated text in ${targetLanguage}.
- Keep the translation conversational, punchy, and suited for high-retention short-form video captions (Reels/TikTok/Shorts).
- Ensure the start and end timestamps correspond accurately to the audio duration when the original thought was spoken.
`
      : `
*** ORIGINAL AUDIO TRANSCRIPTION ***
- Transcribe the spoken text in the exact language spoken.
- Multilingual audio (e.g. English, Hindi, Hinglish, Spanish) should be accurately transcribed as spoken.
`;

    const promptText = `
You are an advanced, high-precision audio transcription and translation model specializing in auto-caption generation for social media (Shorts, Reels, TikToks).
Transcribe ${isTranslation ? `and TRANSLATE the provided audio into ${targetLanguage}` : "the provided audio"} into highly accurate word-level or short phrase-level timestamps.

${languageDirective}

Guidelines:
1. ${
      isTranslation
        ? `TRANSLATION: Translate the speech into ${targetLanguage}. The transcribed 'text' values MUST be in ${targetLanguage}.`
        : `Transcribe the spoken text exactly as heard in its original spoken language.`
    }
2. Support multilingual nuances, slang, and cultural context naturally while preserving emotional tone and energy.
3. Do NOT insert emojis unless the user explicitly asks for emojis in the additional user request details. Keep the caption text clean and professional.
4. Split the subtitles into single words or very short phrases (1-2 words per element max, occasionally 3 words if needed for natural grammar in ${isTranslation ? targetLanguage : "the spoken language"}) to create dynamic, punchy subtitle timings (suitable for fast-paced vertical video editing).
5. For each element, specify precise 'start' and 'end' timestamps in seconds (as floats, e.g., 1.45).
6. Ensure that the 'start' and 'end' timings represent when each word/phrase is articulated in the audio stream.

You MUST return a JSON array of caption objects matching this schema:
[
  {
    "text": "${isTranslation ? "hola" : "welcome"}",
    "start": 0.0,
    "end": 0.45
  },
  {
    "text": "${isTranslation ? "increíble" : "editing"}",
    "start": 0.45,
    "end": 0.95
  }
]

Additional user request details: ${effectivePrompt || "No additional context."}
`;

    // High resiliency: retry transient Gemini API errors (e.g., 503 high demand or 429 rate limit)
    // Also alternates between gemini-3.5-flash and gemini-3.8-flash on temporary demand spikes
    const candidateModels = (process.env.GEMINI_MODELS || "gemini-3.5-flash,gemini-3.8-flash")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean);
    let response;
    let attempt = 0;
    const maxRetries = 3;
    const baseDelayMs = 1500;

    while (true) {
      attempt++;
      const currentModel = candidateModels[(attempt - 1) % candidateModels.length];
      try {
        response = await ai.models.generateContent({
          model: currentModel,
          contents: [
            audioPart,
            { text: promptText }
          ],
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: {
                    type: Type.STRING,
                    description: "The word or short 1-2 word phrase transcribed.",
                  },
                  start: {
                    type: Type.NUMBER,
                    description: "Start timestamp in seconds.",
                  },
                  end: {
                    type: Type.NUMBER,
                    description: "End timestamp in seconds.",
                  },
                },
                required: ["text", "start", "end"],
              },
            },
            temperature: 0.2, // Lower temperature for more accurate and aligned timestamps
          },
        });
        break; // Success, break retry loop!
      } catch (err: any) {
        const errMsg = String(err.message || err);
        const isTransient = 
          err.status === "UNAVAILABLE" || 
          err.status === 503 ||
          err.status === 429 ||
          errMsg.includes("503") ||
          errMsg.includes("UNAVAILABLE") ||
          errMsg.includes("429") ||
          errMsg.includes("RESOURCE_EXHAUSTED") ||
          errMsg.includes("high demand") ||
          errMsg.includes("temporary");

        if (isTransient && attempt < maxRetries) {
          const delay = baseDelayMs * Math.pow(2, attempt - 1);
          console.warn(`Gemini API error on ${currentModel} (attempt ${attempt}/${maxRetries}): ${errMsg}. Retrying with next model in ${delay}ms...`);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        throw err; // Permanent error or out of retries
      }
    }

    const responseText = response.text;
    if (!responseText) {
      throw new Error("Empty response from Gemini transcription service.");
    }

    // Parse and respond with the JSON transcript
    const parsed = JSON.parse(responseText.trim());
    const transcript = (Array.isArray(parsed) ? parsed : [])
      .filter((c: any) => c && typeof c.text === "string")
      .map((c: any) => ({
        text: c.text,
        start: Math.max(0, Number(c.start) || 0),
        end: Math.max(0, Number(c.end) || 0),
      }));

    refund = null; // success: keep the reservation
    res.json({ transcript, usage: usageSummary(entitlement) });

  } catch (error: any) {
    refund?.();
    if (error instanceof QuotaError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error("Transcription error:", error);
    res.status(500).json({
      error: error.message || "An error occurred during audio transcription.",
    });
  }
});

// ---------- On-device transcription metering ----------
// The on-device engine runs in the browser, so the server can only meter it
// on the client's word. Quota is reserved up front and released if the
// browser reports that transcription failed.

const localClaims = new Map<string, { refund: () => void; expires: number }>();

app.post("/api/transcribe/claim", (req, res) => {
  try {
    const seconds = Number(req.body?.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 6 * 3600) {
      return res.status(400).json({ error: "Invalid clip duration." });
    }
    const ent = resolveEntitlement(req);
    assertCanTranscribe(ent, seconds, { translating: Boolean(req.body?.translating) });
    const refund = reserveTranscription(ent, seconds);
    const claimId = crypto.randomUUID();
    localClaims.set(claimId, { refund, expires: Date.now() + 60 * 60 * 1000 });
    res.json({ claimId, usage: usageSummary(ent) });
  } catch (err: any) {
    if (err instanceof QuotaError) return res.status(err.status).json({ error: err.message, code: err.code });
    res.status(500).json({ error: "Could not start transcription." });
  }
});

app.post("/api/transcribe/release", (req, res) => {
  const claim = localClaims.get(String(req.body?.claimId || ""));
  if (claim) {
    claim.refund();
    localClaims.delete(String(req.body.claimId));
  }
  res.json({ ok: true });
});

setInterval(() => {
  const now = Date.now();
  for (const [id, c] of localClaims) if (c.expires < now) localClaims.delete(id);
}, 10 * 60 * 1000).unref();

// ---------- Account / plan ----------

app.get("/api/config", (_req, res) => {
  const plans = getPlans();
  res.json({
    plans,
    checkoutEnabled: stripeEnabled(),
    cloudTranscription: cloudTranscriptionEnabled(),
    serverWhisper: serverWhisperEnabled(),
  });
});

app.get("/api/me", (req, res) => {
  const ent = resolveEntitlement(req);
  const supplied = req.header("x-license-key");
  const lic = supplied ? getLicense(supplied) : null;
  res.json({
    plan: ent.plan,
    usage: usageSummary(ent),
    license: ent.license
      ? { key: ent.license.key, email: ent.license.email, status: ent.license.status }
      : null,
    licenseError: supplied && (!lic || lic.status !== "active")
      ? lic?.status === "revoked"
        ? "This license has been cancelled or refunded."
        : "License key not recognised."
      : null,
  });
});

// ---------- Billing ----------

app.post("/api/billing/checkout", async (req, res) => {
  if (!stripeEnabled()) {
    return res.status(503).json({ error: "Online checkout isn't configured yet. Please contact the seller for a license key." });
  }
  try {
    res.json({ url: await createCheckoutSession(appUrl(req)) });
  } catch (err: any) {
    console.error("Checkout error:", err);
    res.status(502).json({ error: err.message || "Could not start checkout." });
  }
});

app.get("/api/billing/claim", async (req, res) => {
  if (!stripeEnabled()) return res.status(503).json({ error: "Checkout is not configured." });
  try {
    const lic = await claimCheckoutSession(String(req.query.session_id || ""));
    res.json({ key: lic.key, email: lic.email });
  } catch (err: any) {
    res.status(400).json({ error: err.message || "Could not verify payment." });
  }
});

// ---------- Pro exports ----------

app.post("/api/export/after-effects", (req, res) => {
  const ent = resolveEntitlement(req);
  if (!ent.plan.afterEffectsExport) {
    return res.status(402).json({ error: "After Effects export is a Pro feature.", code: "pro_required" });
  }
  const { captions, style, width, height, fps, duration, projectName } = req.body || {};
  if (!Array.isArray(captions) || captions.length === 0 || !style || typeof style !== "object") {
    return res.status(400).json({ error: "Captions and style are required." });
  }
  if (captions.length > 5000) {
    return res.status(413).json({ error: "Too many captions for a single export." });
  }
  try {
    const script = generateAfterEffectsScript({
      captions: captions.map((c: any, i: number) => ({
        id: String(c.id ?? i),
        text: String(c.text ?? "").slice(0, 500),
        start: Number(c.start) || 0,
        end: Number(c.end) || 0,
      })),
      style,
      width: Number(width) || 1080,
      height: Number(height) || 1920,
      fps: Number(fps) || 30,
      duration: Number(duration) || 0,
      projectName: typeof projectName === "string" ? projectName : undefined,
      silent: req.body?.silent === true,
    });
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.send(script);
  } catch (err: any) {
    console.error("AE export error:", err);
    res.status(500).json({ error: "Could not generate the After Effects script." });
  }
});

// Health check endpoint
app.get("/api/health", (req, res) => {
  res.json({ status: "healthy", time: new Date() });
});

// Housekeeping
pruneUsage();
setInterval(pruneUsage, 6 * 60 * 60 * 1000).unref();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    flush();
    process.exit(0);
  });
}

async function startServer() {
  // Vite integration for dev server
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    console.log("Vite development middleware loaded.");
  } else {
    // Serve production static assets
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
    console.log("Serving production static assets from:", distPath);
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running at http://0.0.0.0:${PORT} in ${process.env.NODE_ENV || "development"} mode`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
});
