# Caption Studio Pro

AI-generated, animated captions for Reels, Shorts and TikTok — sold as a freemium web app.

Upload a video → speech recognition turns the audio into punchy, word-timed captions → style and animate them with a live preview → export:

- **Burned-in video** (rendered in the browser at the source resolution, up to 1920px)
- **SRT / VTT / JSON / TXT** for Premiere Pro, DaVinci Resolve, Final Cut, CapCut, YouTube
- **After Effects script (.jsx)** that rebuilds every caption as a native, styled, animated text layer *(Pro)*

## Two speech engines

| | On-device (default, **no API key**) | Cloud AI (optional) |
|---|---|---|
| How it works | OpenAI Whisper running in the browser via transformers.js (WebGPU, falls back to WebAssembly) | Google Gemini, called from the server |
| Cost to you | **$0**, since it runs on the user's hardware | Billed per audio minute |
| Privacy | Video and audio never leave the device | A 16 kHz mono audio track is sent to the server |
| Languages | Transcribes 90+ languages; translates **into English** | Better on Hinglish/mixed speech; translates into 40+ languages; custom phrasing prompts |
| Setup | Nothing | Set `GEMINI_API_KEY` |

The on-device model downloads once from Hugging Face's CDN (Fast ~40 MB, Balanced ~80 MB, Accurate ~250 MB) and is then cached by the browser. If `GEMINI_API_KEY` is set, users get a toggle to choose between the two engines.

## Plans

| | Free | Pro |
|---|---|---|
| Transcriptions | 3 / day | 600 min / month (fair use) |
| Clip length | 60 s | 15 min |
| Watermark on video export | Yes | No |
| Translation (to English on-device, 40+ languages with Cloud AI) | — | ✓ |
| After Effects export | — | ✓ |
| Custom phrasing instructions | — | ✓ |

All limits and the price label are configurable through env vars (see `.env.example`). The After Effects script is generated on the server for Pro licenses only, and free usage is counted per IP *and* per browser ID. Quota is reserved before transcription and refunded if it fails.

How strictly limits are enforced depends on the engine. With **Cloud AI**, clip length is read from the uploaded WAV itself, so it can't be faked. With **on-device**, the browser reports the clip length and asks the server to reserve quota first. That's fine against ordinary users, but a technical user could bypass it by editing the page's JavaScript. Since on-device transcription costs you nothing, that only loses you a possible upgrade, not money. The watermark is drawn in the browser too, so it has the same limitation.

## Run locally

```bash
npm install
cp .env.example .env   # optional: add GEMINI_API_KEY for the Cloud AI engine
npm run dev            # http://localhost:3000
```

Routes: `/` landing page + pricing, `/app` the studio, `/success` post-checkout license claim.

## Getting paid

**Option A — Stripe (automatic).** Create a Product with a recurring Price, then set `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and `APP_URL`. Buyers click *Get Pro* → Stripe Checkout → land on `/success`, where a license key is issued and activated in their browser. Add a webhook endpoint at `https://YOUR_DOMAIN/api/billing/webhook` for `customer.subscription.updated`, `customer.subscription.deleted` (and `charge.refunded` if you use `STRIPE_MODE=payment`) and set `STRIPE_WEBHOOK_SECRET`; cancelled subscriptions revoke the key automatically.

**Option B — any store (Gumroad, Lemon Squeezy, Payhip, manual invoices).** Issue keys yourself and email them to buyers, who paste them into *Upgrade → Already have a license key?*:

```bash
npm run license -- create buyer@example.com   # prints CSP-XXXX-XXXX-XXXX-XXXX
npm run license -- list
npm run license -- revoke CSP-XXXX-XXXX-XXXX-XXXX
```

The running server picks up CLI changes without a restart.

## Deploy

```bash
npm run build
NODE_ENV=production npm start
```

It's a single Node process (Express + static files). Mount a persistent volume at `DATA_DIR` — licenses and usage live in `DATA_DIR/db.json`. That JSON store is meant for a single instance; to run several instances, replace the functions in `server/store.ts` with Postgres or Redis (every caller goes through that module). Set `TRUST_PROXY=true` behind a load balancer.

**Costs:** with the default on-device engine, transcription costs you nothing, and hosting is a small Node server plus static files. The bundle includes the ~27 MB ONNX runtime (6.7 MB gzipped), loaded only when someone transcribes. If you enable Cloud AI, you pay Gemini per audio minute, so tune `FREE_DAILY_TRANSCRIPTIONS` / `FREE_MAX_CLIP_SECONDS` against your bill.

## After Effects export

The exported `.jsx` works in After Effects CC 2018+ (*File › Scripts › Run Script File*). It adds layers to the open composition, or creates one at the video's size if none is open. For each caption it creates:

- a text layer with font, size, fill, highlight colour, stroke, tracking, alignment, position and rotation
- entrance animation keyframes matching the chosen style (pop, bounce, slide, blur reveal, typewriter, whip pan, swing…), plus the exit fade
- a drop shadow effect and, if the style has a background, a rounded box shape layer that follows the text via expressions

Fonts are mapped to their PostScript names, and Arial is used if a font isn't installed. Everything is wrapped in a single undo step.

## Tests

```bash
npm test       # WAV metering, colour/font mapping, AE script run against a mock AE DOM for every preset × animation
npm run lint   # TypeScript
```

## Project layout

```
server.ts               Express app: transcription, plans, billing, exports
server/plans.ts         Plan limits, entitlement + quota enforcement
server/store.ts         JSON-file license & usage store
server/stripe.ts        Checkout, license claim, webhook verification
server/wav.ts           WAV header duration parsing (for metering)
shared/afterEffects.ts  After Effects .jsx generator
src/workers/whisper.worker.ts  On-device Whisper speech recognition (Web Worker)
src/lib/captionGrouping.ts     Word timings -> short 1–3 word captions
scripts/license.ts      License admin CLI
src/pages/              Landing + checkout success pages
src/App.tsx             Caption studio
src/lib/account.ts      Client plan/license state
```
