import React, { useState } from "react";
import {
  ArrowRight,
  Check,
  Clapperboard,
  Film,
  Languages,
  Loader2,
  Palette,
  Wand2,
  Zap,
} from "lucide-react";
import { startCheckout, useAppConfig } from "../lib/account";
import { proFeatureList } from "../components/UpgradeModal";

const FEATURES = [
  {
    icon: Wand2,
    title: "Word-perfect AI timing",
    body: "Upload a clip and get punchy 1–3 word captions aligned to every spoken word. Works with 90+ spoken languages.",
  },
  {
    icon: Palette,
    title: "Viral-ready styles",
    body: "Bold creator presets, highlight keywords, outlines, shadows, backgrounds and 11 entrance animations — all live-previewed.",
  },
  {
    icon: Languages,
    title: "Private by design",
    body: "Speech recognition runs right in your browser. Your video and audio never leave your computer.",
  },
  {
    icon: Clapperboard,
    title: "After Effects export",
    body: "Download a script that rebuilds every caption as a native, animated AE text layer — fully editable, no plugin install.",
  },
  {
    icon: Film,
    title: "Burned-in video",
    body: "Render the captioned video right in your browser at full resolution, ready to post.",
  },
  {
    icon: Zap,
    title: "Works with every editor",
    body: "SRT, VTT, JSON and TXT export for Premiere Pro, DaVinci Resolve, Final Cut, CapCut and YouTube.",
  },
];

const FAQ = [
  {
    q: "Do you upload my video?",
    a: "No. Captions are generated on your own device with an open-source speech model that downloads once and is then cached. Your video and audio stay in your browser.",
  },
  {
    q: "How does the After Effects export work?",
    a: "You download a .jsx file and run it via File › Scripts › Run Script File. It creates one styled, animated text layer per caption inside your open comp (or a new one). Works in AE CC 2018 and newer.",
  },
  {
    q: "Which languages are supported?",
    a: "Transcription works for 90+ spoken languages, including Hindi, Spanish, Arabic and more. Pro can also translate any spoken language into English captions.",
  },
  {
    q: "Can I cancel anytime?",
    a: "Yes. Cancel from the Stripe receipt email link and you keep Pro until the end of the billing period.",
  },
];

export default function Landing() {
  const config = useAppConfig();
  const cloud = Boolean(config?.cloudTranscription);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const free = config?.plans.free;
  const pro = config?.plans.pro;

  const buy = async () => {
    setBusy(true);
    setErr(null);
    try {
      await startCheckout();
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-[#F5F5F7] font-sans antialiased">
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#1C1C1E]/75 backdrop-blur-2xl">
        <div className="max-w-6xl mx-auto px-6 h-14 flex items-center justify-between">
          <a href="/" className="font-semibold tracking-tight">Caption Studio Pro</a>
          <nav className="flex items-center gap-6 text-xs text-[#86868B]">
            <a href="#features" className="hidden sm:inline hover:text-[#F5F5F7]">Features</a>
            <a href="#pricing" className="hidden sm:inline hover:text-[#F5F5F7]">Pricing</a>
            <a href="#faq" className="hidden sm:inline hover:text-[#F5F5F7]">FAQ</a>
            <a href="/app" className="px-4 py-2 rounded-lg bg-[#0A84FF] hover:bg-[#0071E3] text-white font-medium">
              Open Studio
            </a>
          </nav>
        </div>
      </header>

      <section className="max-w-6xl mx-auto px-6 pt-24 pb-20 text-center">
        <p className="text-xs font-semibold text-[#FFD60A] tracking-wide uppercase">AI captions for Reels, Shorts & TikTok</p>
        <h1 className="mt-4 text-4xl sm:text-6xl font-bold tracking-tight leading-[1.05]">
          Scroll-stopping captions.
          <br />
          <span className="text-[#0A84FF]">In under a minute.</span>
        </h1>
        <p className="mt-6 max-w-2xl mx-auto text-base text-[#86868B] leading-relaxed">
          Drop in a video, get perfectly timed animated captions, style them like the top creators, then export
          burned-in video, subtitle files — or editable After Effects layers.
        </p>
        <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-3">
          <a
            href="/app"
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#0A84FF] hover:bg-[#0071E3] text-white text-sm font-medium"
          >
            Caption a video free <ArrowRight className="w-4 h-4" />
          </a>
          <a href="#pricing" className="px-6 py-3 rounded-xl bg-[#1C1C1E] border border-white/[0.08] text-sm font-medium hover:bg-[#2C2C2E]">
            See pricing
          </a>
        </div>
        <p className="mt-4 text-xs text-[#86868B]">No sign-up needed · {free?.dailyTranscriptions ?? 3} free videos a day</p>
      </section>

      <section id="features" className="max-w-6xl mx-auto px-6 py-16 scroll-mt-16">
        <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-center">Everything a short-form editor needs</h2>
        <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="bg-[#1C1C1E] border border-white/[0.08] rounded-2xl p-6">
              <Icon className="w-5 h-5 text-[#0A84FF]" />
              <h3 className="mt-4 text-sm font-semibold">{title}</h3>
              <p className="mt-2 text-xs text-[#86868B] leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="pricing" className="max-w-4xl mx-auto px-6 py-16 scroll-mt-16">
        <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-center">Simple pricing</h2>
        <p className="mt-2 text-center text-sm text-[#86868B]">Start free. Upgrade when captions become part of your workflow.</p>
        <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-[#1C1C1E] border border-white/[0.08] rounded-2xl p-7 flex flex-col">
            <h3 className="text-sm font-semibold text-[#86868B]">Free</h3>
            <p className="mt-2 text-4xl font-bold">$0</p>
            <ul className="mt-6 space-y-2.5 text-xs flex-1">
              {[
                `${free?.dailyTranscriptions ?? 3} transcriptions per day`,
                `Clips up to ${free?.maxClipSeconds ?? 60} seconds`,
                "All caption styles & animations",
                "SRT / VTT / JSON / TXT export",
                "Video export with watermark",
              ].map((f) => (
                <li key={f} className="flex gap-2"><Check className="w-3.5 h-3.5 text-[#86868B] shrink-0" />{f}</li>
              ))}
            </ul>
            <a href="/app" className="mt-8 text-center py-3 rounded-xl bg-[#2C2C2E] hover:bg-[#3A3A3C] text-sm font-medium">
              Start free
            </a>
          </div>

          <div className="relative bg-[#1C1C1E] border border-[#0A84FF]/60 rounded-2xl p-7 flex flex-col shadow-[0_0_60px_rgba(10,132,255,0.15)]">
            <span className="absolute -top-3 left-7 px-2.5 py-1 rounded-full bg-[#0A84FF] text-[10px] font-semibold uppercase tracking-wide">
              Most popular
            </span>
            <h3 className="text-sm font-semibold text-[#0A84FF]">Pro</h3>
            <p className="mt-2 text-4xl font-bold">{pro?.priceLabel ?? "$12/mo"}</p>
            <ul className="mt-6 space-y-2.5 text-xs flex-1">
              {proFeatureList(pro, cloud).map((f) => (
                <li key={f} className="flex gap-2"><Check className="w-3.5 h-3.5 text-[#30D158] shrink-0" />{f}</li>
              ))}
            </ul>
            {config?.checkoutEnabled ? (
              <button
                type="button"
                onClick={buy}
                disabled={busy}
                className="mt-8 flex items-center justify-center gap-2 py-3 rounded-xl bg-[#0A84FF] hover:bg-[#0071E3] disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Get Pro
              </button>
            ) : (
              <a href="/app" className="mt-8 text-center py-3 rounded-xl bg-[#0A84FF] hover:bg-[#0071E3] text-white text-sm font-medium">
                Enter license key in the Studio
              </a>
            )}
            {err && <p className="mt-3 text-xs text-[#FF453A]">{err}</p>}
          </div>
        </div>
      </section>

      <section id="faq" className="max-w-3xl mx-auto px-6 py-16 scroll-mt-16">
        <h2 className="text-2xl font-semibold tracking-tight text-center">Questions</h2>
        <div className="mt-8 divide-y divide-white/[0.08] border-y border-white/[0.08]">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="group py-4">
              <summary className="cursor-pointer text-sm font-medium list-none flex justify-between items-center">
                {q}
                <span className="text-[#86868B] group-open:rotate-45 transition-transform text-lg leading-none">+</span>
              </summary>
              <p className="mt-3 text-xs text-[#86868B] leading-relaxed">{a}</p>
            </details>
          ))}
        </div>
      </section>

      <footer className="border-t border-white/[0.06] py-8 text-center text-xs text-[#86868B]">
        © {new Date().getFullYear()} Caption Studio Pro
      </footer>
    </div>
  );
}
