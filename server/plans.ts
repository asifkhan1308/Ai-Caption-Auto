/**
 * Plan definitions + entitlement resolution.
 * Every number is overridable via env so pricing experiments need no code change.
 */
import type { Request } from "express";
import {
  addUsage,
  dayPeriod,
  getLicense,
  getUsage,
  monthPeriod,
  refundUsage,
  type License,
  type PlanId,
} from "./store";

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

export interface PlanLimits {
  id: PlanId;
  name: string;
  priceLabel: string;
  /** max length of a single uploaded clip, seconds */
  maxClipSeconds: number;
  /** free: transcriptions per UTC day. pro: not used (0) */
  dailyTranscriptions: number;
  /** pro: fair-use transcription minutes per UTC month. free: not used (0) */
  monthlyMinutes: number;
  translation: boolean;
  watermark: boolean;
  afterEffectsExport: boolean;
  customPrompt: boolean;
}

export function getPlans(): Record<PlanId, PlanLimits> {
  return {
    free: {
      id: "free",
      name: "Free",
      priceLabel: "$0",
      maxClipSeconds: num(process.env.FREE_MAX_CLIP_SECONDS, 60),
      dailyTranscriptions: num(process.env.FREE_DAILY_TRANSCRIPTIONS, 3),
      monthlyMinutes: 0,
      translation: false,
      watermark: true,
      afterEffectsExport: false,
      customPrompt: false,
    },
    pro: {
      id: "pro",
      name: "Pro",
      priceLabel: process.env.PRO_PRICE_LABEL || "$12/mo",
      maxClipSeconds: num(process.env.PRO_MAX_CLIP_SECONDS, 900),
      dailyTranscriptions: 0,
      monthlyMinutes: num(process.env.PRO_MONTHLY_MINUTES, 600),
      translation: true,
      watermark: false,
      afterEffectsExport: true,
      customPrompt: true,
    },
  };
}

export interface Entitlement {
  plan: PlanLimits;
  license: License | null;
  /** usage subjects to meter against */
  subjects: string[];
}

export function clientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
}

export function resolveEntitlement(req: Request): Entitlement {
  const plans = getPlans();
  const license = getLicense(req.header("x-license-key"));
  if (license && license.status === "active" && license.plan === "pro") {
    return { plan: plans.pro, license, subjects: [`lic:${license.key}`] };
  }
  // Free users are metered by BOTH IP and the browser's client id, so
  // clearing localStorage or switching networks alone doesn't reset quota.
  const cid = String(req.header("x-client-id") || "").slice(0, 64).replace(/[^\w-]/g, "");
  const subjects = [`ip:${clientIp(req)}`];
  if (cid) subjects.push(`cid:${cid}`);
  return { plan: plans.free, license: null, subjects };
}

export function usageSummary(ent: Entitlement) {
  if (ent.plan.id === "pro") {
    const u = getUsage(monthPeriod(), ent.subjects[0]);
    return {
      period: "month" as const,
      used: Math.round((u.seconds / 60) * 10) / 10,
      limit: ent.plan.monthlyMinutes,
      unit: "minutes" as const,
    };
  }
  const used = Math.max(...ent.subjects.map((s) => getUsage(dayPeriod(), s).count));
  return {
    period: "day" as const,
    used,
    limit: ent.plan.dailyTranscriptions,
    unit: "transcriptions" as const,
  };
}

export class QuotaError extends Error {
  constructor(message: string, public code: string, public status = 402) {
    super(message);
  }
}

/** Throws QuotaError if this job isn't allowed. */
export function assertCanTranscribe(
  ent: Entitlement,
  seconds: number,
  opts: { translating: boolean }
) {
  const p = ent.plan;
  if (seconds > p.maxClipSeconds) {
    throw new QuotaError(
      p.id === "free"
        ? `Free plan supports clips up to ${p.maxClipSeconds}s. This one is ${Math.round(seconds)}s — upgrade to Pro for clips up to ${Math.round(getPlans().pro.maxClipSeconds / 60)} minutes.`
        : `Clips are limited to ${Math.round(p.maxClipSeconds / 60)} minutes. Trim the video and try again.`,
      "clip_too_long",
      413
    );
  }
  if (opts.translating && !p.translation) {
    throw new QuotaError("Translation into other languages is a Pro feature.", "pro_required");
  }
  const usage = usageSummary(ent);
  if (p.id === "free" && usage.used >= p.dailyTranscriptions) {
    throw new QuotaError(
      `You've used all ${p.dailyTranscriptions} free transcriptions for today. Upgrade to Pro for unlimited captioning.`,
      "quota_exceeded",
      429
    );
  }
  if (p.id === "pro" && usage.used + seconds / 60 > p.monthlyMinutes) {
    throw new QuotaError(
      `You've reached this month's fair-use limit of ${p.monthlyMinutes} minutes. It resets on the 1st.`,
      "quota_exceeded",
      429
    );
  }
}

/**
 * Reserve quota before the (expensive) AI call so concurrent requests can't
 * slip past the limit. Returns a function that refunds the reservation.
 */
export function reserveTranscription(ent: Entitlement, seconds: number): () => void {
  const period = ent.plan.id === "pro" ? monthPeriod() : dayPeriod();
  for (const s of ent.subjects) addUsage(period, s, seconds);
  let refunded = false;
  return () => {
    if (refunded) return;
    refunded = true;
    for (const s of ent.subjects) refundUsage(period, s, seconds);
  };
}
