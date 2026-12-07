/**
 * Minimal Stripe integration over the REST API (no SDK dependency).
 *
 * Flow:
 *  1. POST /api/billing/checkout   -> creates a Checkout Session, returns its URL
 *  2. Stripe redirects to /success?session_id=...
 *  3. GET  /api/billing/claim      -> verifies the session is paid and issues
 *                                     (or re-returns) a license key
 *  4. POST /api/billing/webhook    -> revokes the license when the
 *                                     subscription is cancelled / unpaid
 */
import crypto from "crypto";
import { createLicense, findLicense, revokeLicense, type License } from "./store";

const API = "https://api.stripe.com/v1";

export function stripeEnabled() {
  return Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_ID);
}

async function stripe(method: "GET" | "POST", path: string, form?: Record<string, string>) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const json: any = await res.json();
  if (!res.ok) {
    throw new Error(json?.error?.message || `Stripe API error (${res.status})`);
  }
  return json;
}

export async function createCheckoutSession(appUrl: string) {
  const mode = process.env.STRIPE_MODE === "payment" ? "payment" : "subscription";
  const session = await stripe("POST", "/checkout/sessions", {
    mode,
    "line_items[0][price]": process.env.STRIPE_PRICE_ID!,
    "line_items[0][quantity]": "1",
    allow_promotion_codes: "true",
    success_url: `${appUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appUrl}/#pricing`,
  });
  return session.url as string;
}

/** Idempotent: calling twice for the same session returns the same license. */
export async function claimCheckoutSession(sessionId: string): Promise<License> {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error("Invalid session id.");

  const existing = findLicense((l) => l.stripeSessionId === sessionId);
  if (existing) return existing;

  const s = await stripe("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
  const paid = s.status === "complete" && (s.payment_status === "paid" || s.payment_status === "no_payment_required");
  if (!paid) throw new Error("Payment has not completed yet.");

  // Re-check after the await in case of a concurrent claim.
  const again = findLicense((l) => l.stripeSessionId === sessionId);
  if (again) return again;

  return createLicense({
    plan: "pro",
    email: s.customer_details?.email || s.customer_email || null,
    source: "stripe",
    stripeSessionId: sessionId,
    stripeSubscriptionId: typeof s.subscription === "string" ? s.subscription : s.subscription?.id,
    stripeCustomerId: typeof s.customer === "string" ? s.customer : s.customer?.id,
  });
}

export function verifyWebhook(rawBody: Buffer, header: string | undefined): any {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured.");
  if (!header) throw new Error("Missing Stripe-Signature header.");

  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i), kv.slice(i + 1)];
    })
  );
  const t = parts.t;
  const sigs = header
    .split(",")
    .filter((kv) => kv.startsWith("v1="))
    .map((kv) => kv.slice(3));
  if (!t || sigs.length === 0) throw new Error("Malformed Stripe-Signature header.");

  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) throw new Error("Webhook timestamp outside tolerance.");

  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody.toString("utf8")}`).digest("hex");
  const ok = sigs.some((s) => {
    const a = Buffer.from(s, "hex");
    const b = Buffer.from(expected, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
  if (!ok) throw new Error("Invalid webhook signature.");
  return JSON.parse(rawBody.toString("utf8"));
}

export function handleWebhookEvent(event: any) {
  const obj = event?.data?.object;
  switch (event?.type) {
    case "customer.subscription.deleted": {
      const lic = findLicense((l) => l.stripeSubscriptionId === obj?.id);
      if (lic) revokeLicense(lic.key);
      break;
    }
    case "customer.subscription.updated": {
      if (["canceled", "unpaid", "incomplete_expired"].includes(obj?.status)) {
        const lic = findLicense((l) => l.stripeSubscriptionId === obj?.id);
        if (lic) revokeLicense(lic.key);
      }
      break;
    }
    case "charge.refunded": {
      // One-time purchase refunded -> revoke.
      const lic = findLicense((l) => l.stripeCustomerId === obj?.customer && l.source === "stripe");
      if (lic && process.env.STRIPE_MODE === "payment") revokeLicense(lic.key);
      break;
    }
  }
}
