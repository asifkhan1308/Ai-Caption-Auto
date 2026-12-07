import React, { useEffect, useState } from "react";
import { CheckCircle2, Copy, Loader2, AlertCircle } from "lucide-react";
import { storeLicense } from "../lib/account";

export default function Success() {
  const [state, setState] = useState<
    { status: "loading" } | { status: "ok"; key: string; email: string | null } | { status: "error"; message: string }
  >({ status: "loading" });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const sessionId = new URLSearchParams(window.location.search).get("session_id");
    if (!sessionId) {
      setState({ status: "error", message: "Missing checkout session." });
      return;
    }
    let tries = 0;
    const claim = async () => {
      try {
        const r = await fetch(`/api/billing/claim?session_id=${encodeURIComponent(sessionId)}`);
        const data = await r.json();
        if (!r.ok) throw new Error(data.error);
        storeLicense(data.key);
        setState({ status: "ok", key: data.key, email: data.email });
      } catch (e: any) {
        // Payment can take a few seconds to settle.
        if (++tries < 5) setTimeout(claim, 2000);
        else setState({ status: "error", message: e.message || "Could not verify payment." });
      }
    };
    claim();
  }, []);

  return (
    <div className="min-h-screen bg-black text-[#F5F5F7] font-sans flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#1C1C1E] border border-white/[0.08] rounded-2xl p-8 text-center">
        {state.status === "loading" && (
          <>
            <Loader2 className="w-8 h-8 mx-auto text-[#0A84FF] animate-spin" />
            <p className="mt-4 text-sm text-[#86868B]">Confirming your payment…</p>
          </>
        )}
        {state.status === "ok" && (
          <>
            <CheckCircle2 className="w-10 h-10 mx-auto text-[#30D158]" />
            <h1 className="mt-4 text-xl font-semibold">Welcome to Pro</h1>
            <p className="mt-2 text-xs text-[#86868B]">
              Pro is active in this browser. Save your license key to use it on other devices
              {state.email ? ` (${state.email})` : ""}.
            </p>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(state.key);
                setCopied(true);
              }}
              className="mt-5 w-full flex items-center justify-center gap-2 font-mono text-sm bg-[#2C2C2E] border border-white/[0.08] rounded-xl py-3 cursor-pointer hover:bg-[#3A3A3C]"
            >
              {state.key} <Copy className="w-3.5 h-3.5 text-[#86868B]" />
            </button>
            <p className="mt-1 h-4 text-[11px] text-[#30D158]">{copied ? "Copied" : ""}</p>
            <a href="/app" className="mt-4 block py-3 rounded-xl bg-[#0A84FF] hover:bg-[#0071E3] text-white text-sm font-medium">
              Open the Studio
            </a>
          </>
        )}
        {state.status === "error" && (
          <>
            <AlertCircle className="w-10 h-10 mx-auto text-[#FF453A]" />
            <h1 className="mt-4 text-lg font-semibold">We couldn't confirm the payment</h1>
            <p className="mt-2 text-xs text-[#86868B]">{state.message} If you were charged, reply to your receipt email and we'll send your key.</p>
            <a href="/" className="mt-6 inline-block text-xs text-[#0A84FF]">Back to home</a>
          </>
        )}
      </div>
    </div>
  );
}
