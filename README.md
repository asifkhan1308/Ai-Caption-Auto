# Caption Studio Pro

AI-generated, animated captions for Reels, Shorts and TikTok — sold as a freemium web app.

Upload a video → Gemini transcribes the audio into punchy, word-timed captions → style and animate them with a live preview → export:

- **Burned-in video** (rendered in the browser at the source resolution, up to 1920px)
- **SRT / VTT / JSON / TXT** for Premiere Pro, DaVinci Resolve, Final Cut, CapCut, YouTube
- **After Effects script (.jsx)** that rebuilds every caption as a native, styled, animated text layer *(Pro)*

Video never leaves the user's browser; only a compressed 16 kHz mono audio track is sent to the server.

## Plans

| | Free | Pro |
|---|---|---|
| Transcriptions | 3 / day | 600 min / month (fair use) |
| Clip length | 60 s | 15 min |
| Watermark on video export | Yes | No |
| Translation into 40+ languages | — | ✓ |
| After Effects export | — | ✓ |
| Custom phrasing instructions | — | ✓ |

All limits and the price label are configurable through env vars (see `.env.example`). Limits are **enforced on the server**: clip length is read from the uploaded WAV itself, free usage is metered per IP *and* browser ID, quota is reserved before the AI call and refunded if it fails, and the After Effects script is generated server-side for Pro licenses only.

## Run locally

```bash
npm install
cp .env.example .env   # add your GEMINI_API_KEY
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

**Costs:** you pay Gemini per audio minute. Watch the free-tier limits against your Gemini bill and tune `FREE_DAILY_TRANSCRIPTIONS` / `FREE_MAX_CLIP_SECONDS` to match.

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
scripts/license.ts      License admin CLI
src/pages/              Landing + checkout success pages
src/App.tsx             Caption studio
src/lib/account.ts      Client plan/license state
```
