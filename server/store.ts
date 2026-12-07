/**
 * Tiny JSON-file persistence layer for licenses and usage metering.
 *
 * Good enough for a single-instance deployment (one VPS / one Cloud Run
 * instance with a mounted volume). For multi-instance scale, swap these
 * functions for Postgres/Redis — every caller goes through this module.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";

export type PlanId = "free" | "pro";

export interface License {
  key: string;
  plan: PlanId;
  email: string | null;
  status: "active" | "revoked";
  source: "stripe" | "manual";
  stripeSessionId?: string;
  stripeSubscriptionId?: string;
  stripeCustomerId?: string;
  createdAt: string;
  revokedAt?: string;
}

interface UsageBucket {
  count: number;
  seconds: number;
}

interface DB {
  licenses: Record<string, License>;
  // usage[bucketKey] where bucketKey = `${period}:${subject}`
  usage: Record<string, UsageBucket>;
}

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

let db: DB | null = null;
let knownMtime = 0;

function fileMtime(): number {
  try {
    return fs.statSync(DB_FILE).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Returns the in-memory DB, re-reading the file if something else (e.g. the
 * `npm run license` CLI) modified it. Licenses on disk win; usage counters in
 * memory win (they change far more often and are only written by the server).
 */
function load(): DB {
  const mtime = fileMtime();
  if (db && mtime === knownMtime) return db;
  let disk: DB = { licenses: {}, usage: {} };
  try {
    disk = JSON.parse(fs.readFileSync(DB_FILE, "utf8")) as DB;
    disk.licenses ||= {};
    disk.usage ||= {};
  } catch {
    // first run or unreadable file: start empty
  }
  db = db
    ? { licenses: { ...db.licenses, ...disk.licenses }, usage: { ...disk.usage, ...db.usage } }
    : disk;
  knownMtime = mtime;
  return db;
}

let writeTimer: NodeJS.Timeout | null = null;
function persist() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    flush();
  }, 50);
}

export function flush() {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  if (!db) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
  knownMtime = fileMtime();
}

// ---------- Licenses ----------

export function generateLicenseKey(): string {
  // CSP-XXXX-XXXX-XXXX-XXXX using an unambiguous alphabet
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(16);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `CSP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

export function normalizeKey(key: unknown): string | null {
  if (typeof key !== "string") return null;
  const k = key.trim().toUpperCase();
  return /^CSP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(k) ? k : null;
}

export function createLicense(input: Omit<License, "key" | "createdAt" | "status">): License {
  const store = load();
  let key = generateLicenseKey();
  while (store.licenses[key]) key = generateLicenseKey();
  const license: License = {
    ...input,
    key,
    status: "active",
    createdAt: new Date().toISOString(),
  };
  store.licenses[key] = license;
  persist();
  return license;
}

export function getLicense(key: unknown): License | null {
  const k = normalizeKey(key);
  if (!k) return null;
  return load().licenses[k] || null;
}

export function findLicense(pred: (l: License) => boolean): License | null {
  return Object.values(load().licenses).find(pred) || null;
}

export function revokeLicense(key: string) {
  const l = load().licenses[key];
  if (l && l.status !== "revoked") {
    l.status = "revoked";
    l.revokedAt = new Date().toISOString();
    persist();
  }
}

export function listLicenses(): License[] {
  return Object.values(load().licenses);
}

// ---------- Usage metering ----------

export function dayPeriod(d = new Date()) {
  return d.toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
}

export function monthPeriod(d = new Date()) {
  return d.toISOString().slice(0, 7); // YYYY-MM (UTC)
}

export function getUsage(period: string, subject: string): UsageBucket {
  return load().usage[`${period}:${subject}`] || { count: 0, seconds: 0 };
}

export function addUsage(period: string, subject: string, seconds: number) {
  const store = load();
  const k = `${period}:${subject}`;
  const b = store.usage[k] || { count: 0, seconds: 0 };
  b.count += 1;
  b.seconds += seconds;
  store.usage[k] = b;
  persist();
}

/** Drop usage buckets older than ~2 months so the file doesn't grow forever. */
export function pruneUsage() {
  const store = load();
  const cutoff = new Date();
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 2);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  let changed = false;
  for (const k of Object.keys(store.usage)) {
    const period = k.split(":")[0];
    if (period.padEnd(10, "-00") < cutoffStr) {
      delete store.usage[k];
      changed = true;
    }
  }
  if (changed) persist();
}

/** Undo one addUsage() call, e.g. when the AI request fails after reserving quota. */
export function refundUsage(period: string, subject: string, seconds: number) {
  const store = load();
  const k = `${period}:${subject}`;
  const b = store.usage[k];
  if (!b) return;
  b.count = Math.max(0, b.count - 1);
  b.seconds = Math.max(0, b.seconds - seconds);
  persist();
}
