import React, { useState } from "react";
import { Check, KeyRound, Loader2, X, Sparkles } from "lucide-react";
import {
  AccountState,
  AppConfig,
  startCheckout,
  storeLicense,
} from "../lib/account";

interface Props {
  open: boolean;
  onClose: () => void;
  reason?: string | null;
  config: AppConfig | null;
  account: AccountState | null;
}

export function proFeatureList(pro?: AppConfig["plans"]["pro"], cloud = false) {
  return [
    `Clips up to ${pro ? Math.round(pro.maxClipSeconds / 60) : 15} minutes`,
    `${pro?.monthlyMinutes ?? 600} transcription minutes / month`,
    "No watermark on exported video",
    cloud ? "Translate captions into 40+ languages" : "Translate any language into English captions",
    "After Effects export (editable text layers)",
    "Custom phrasing & dialect instructions",
  ];
}

export default function UpgradeModal({ open, onClose, reason, config, account }: Props) {
  const [keyInput, setKeyInput] = useState("");
  const [busy, setBusy] = useState<"checkout" | "key" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;
  const pro = config?.plans.pro;
  const isPro = account?.plan.id === "pro";

  const onCheckout = async () => {
    setBusy("checkout");
    setError(null);
    try {
      await startCheckout();
    } catch (e: any) {
      setError(e.message);
      setBusy(null);
    }
  };

  const onActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = keyInput.trim().toUpperCase();
    if (!key) return;
    setBusy("key");
    setError(null);
    try {
      const r = await fetch("/api/me", { headers: { "X-License-Key": key } });
      const data = await r.json();
      if (data.plan?.id !== "pro") throw new Error(data.licenseError || "That key isn't valid.");
      storeLicense(key);
      setKeyInput("");
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="upgrade-title"
    >
      <div
        className="relative w-full max-w-md bg-[#1C1C1E] border border-white/[0.1] rounded-2xl p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 text-[#86868B] hover:text-[#F5F5F7] cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>

        {isPro ? (
          <div className="space-y-4">
            <h2 id="upgrade-title" className="text-lg font-semibold tracking-tight">
              You're on Pro
            </h2>
            <p className="text-xs text-[#86868B]">
              License <span className="font-mono text-[#F5F5F7]">{account?.license?.key}</span>
              {account?.license?.email ? ` · ${account.license.email}` : ""}
            </p>
            <button
              type="button"
              onClick={() => {
                storeLicense(null);
                onClose();
              }}
              className="text-xs text-[#FF453A] hover:underline cursor-pointer"
            >
              Remove license from this browser
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div>
              <div className="flex items-center gap-2 text-[#FFD60A] text-xs font-semibold">
                <Sparkles className="w-3.5 h-3.5" /> Caption Studio Pro
              </div>
              <h2 id="upgrade-title" className="text-xl font-semibold tracking-tight mt-1">
                Upgrade for {pro?.priceLabel ?? "Pro"}
              </h2>
              {reason && <p className="text-xs text-[#FF9F0A] mt-2 leading-relaxed">{reason}</p>}
            </div>

            <ul className="space-y-2">
              {proFeatureList(pro, config?.cloudTranscription).map((f) => (
                <li key={f} className="flex items-start gap-2 text-xs text-[#F5F5F7]">
                  <Check className="w-3.5 h-3.5 text-[#30D158] shrink-0 mt-px" />
                  {f}
                </li>
              ))}
            </ul>

            {config?.checkoutEnabled && (
              <button
                type="button"
                onClick={onCheckout}
                disabled={busy !== null}
                className="w-full flex items-center justify-center gap-2 py-3 bg-[#0A84FF] hover:bg-[#0071E3] disabled:opacity-50 text-white text-sm font-medium rounded-xl transition cursor-pointer"
              >
                {busy === "checkout" && <Loader2 className="w-4 h-4 animate-spin" />}
                Upgrade to Pro
              </button>
            )}

            <form onSubmit={onActivate} className="space-y-2 pt-4 border-t border-white/[0.06]">
              <label htmlFor="license-key" className="text-xs font-medium text-[#86868B] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" /> Already have a license key?
              </label>
              <div className="flex gap-2">
                <input
                  id="license-key"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="CSP-XXXX-XXXX-XXXX-XXXX"
                  spellCheck={false}
                  autoComplete="off"
                  className="flex-1 min-w-0 bg-[#2C2C2E] border border-white/[0.08] focus:border-[#0A84FF] text-[#F5F5F7] text-xs font-mono rounded-xl px-3 py-2.5 outline-none"
                />
                <button
                  type="submit"
                  disabled={busy !== null || !keyInput.trim()}
                  className="px-4 bg-[#2C2C2E] hover:bg-[#3A3A3C] disabled:opacity-40 text-xs font-medium rounded-xl border border-white/[0.08] cursor-pointer"
                >
                  {busy === "key" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Activate"}
                </button>
              </div>
            </form>

            {error && <p className="text-xs text-[#FF453A]">{error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
