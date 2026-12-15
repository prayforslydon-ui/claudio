import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, Check, Download, KeyRound, Loader2, LogIn, RotateCcw, Sparkles, Zap } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import type { CliStatus, Provider } from "../lib/types";
import { Typewriter } from "./Greeting";
import logo from "../assets/logo.png";

type Step = "installed" | "connected";
type ProvState = { installing: boolean; testing: boolean; ready: boolean; error: string | null; info: string | null };

const META: Record<Provider, { name: string; via: string; color: string; account: string }> = {
  claude: { name: "Claude", via: "Claude Code", color: "var(--color-claude)", account: "ton compte Claude (Pro ou Max)" },
  gemini: { name: "Gemini", via: "Antigravity CLI", color: "var(--color-gemini)", account: "ton compte Google (gratuit, AI Pro ou Ultra)" },
};

function Dot({ done, active }: { done: boolean; active: boolean }) {
  return (
    <span className={`grid h-6 w-6 place-items-center rounded-full text-[11px] transition ${done ? "bg-saver text-ink-950" : active ? "bg-white/15 text-ink-100 ring-2 ring-white/30" : "bg-white/5 text-ink-500"}`}>
      {done ? <Check size={13} strokeWidth={3} /> : null}
    </span>
  );
}

function ProviderCard({ p, status, state, onInstall, onLogin, onTest, delay }: {
  p: Provider;
  status: CliStatus | null;
  state: ProvState;
  onInstall: () => void;
  onLogin: () => void;
  onTest: () => void;
  delay: number;
}) {
  const m = META[p];
  const found = !!status?.[p].found;
  const step: Step = found ? "connected" : "installed";
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, type: "spring", stiffness: 200, damping: 22 }}
      className={`glass relative overflow-hidden rounded-3xl p-6 ${state.ready ? "ring-1 ring-saver/50" : ""}`}
    >
      <span className="absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-25 blur-3xl" style={{ background: m.color }} />
      <div className="mb-5 flex items-center gap-3">
        <span className="h-3 w-3 rounded-full" style={{ background: m.color, boxShadow: `0 0 14px ${m.color}` }} />
        <span className="text-lg font-semibold">{m.name}</span>
        <span className="text-xs text-ink-500">via {m.via}</span>
        <AnimatePresence>
          {state.ready && (
            <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className="ml-auto inline-flex items-center gap-1 rounded-full bg-saver/15 px-2.5 py-1 text-xs font-medium text-saver">
              <Check size={12} strokeWidth={3} /> Prêt
            </motion.span>
          )}
        </AnimatePresence>
      </div>

      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Dot done={found} active={step === "installed"} />
          <span className={`flex-1 text-sm ${found ? "text-ink-300" : "text-ink-100"}`}>{found ? `${m.via} installé` : `Installer ${m.via}`}</span>
          {!found && (
            <button onClick={onInstall} disabled={state.installing} className="inline-flex items-center gap-1.5 rounded-lg bg-ink-100 px-3 py-1.5 text-xs font-medium text-ink-950 disabled:opacity-60">
              {state.installing ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              {state.installing ? "Installation…" : "Installer"}
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <Dot done={state.ready} active={found && !state.ready} />
          <span className={`flex-1 text-sm ${found ? "text-ink-100" : "text-ink-500"}`}>Se connecter avec {m.account}</span>
        </div>
        {found && !state.ready && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="flex flex-wrap gap-2 pl-9">
            <button onClick={onLogin} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs text-ink-100 hover:bg-white/5">
              <LogIn size={13} /> 1. Ouvrir la connexion
            </button>
            <button onClick={onTest} disabled={state.testing} className="inline-flex items-center gap-1.5 rounded-lg bg-ink-100 px-3 py-1.5 text-xs font-medium text-ink-950 disabled:opacity-60">
              {state.testing ? <Loader2 size={13} className="animate-spin" /> : <Zap size={13} />} 2. Vérifier
            </button>
          </motion.div>
        )}
        {state.info && <p className="pl-9 text-xs text-saver">{state.info}</p>}
        {state.error && <p className="pl-9 text-xs text-red-300">{state.error}</p>}
      </div>
    </motion.div>
  );
}

export function Onboarding({ onDone, onUseKeys }: { onDone: (ready: Record<Provider, boolean>) => void; onUseKeys: () => void }) {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [typed, setTyped] = useState(false);
  const init: ProvState = { installing: false, testing: false, ready: false, error: null, info: null };
  const [st, setSt] = useState<Record<Provider, ProvState>>({ claude: init, gemini: init });
  const patch = (p: Provider, v: Partial<ProvState>) => setSt((s) => ({ ...s, [p]: { ...s[p], ...v } }));

  const refresh = () => api.cliStatus().then(setStatus).catch(() => {});
  useEffect(() => {
    refresh();
  }, []);

  const install = async (p: Provider) => {
    patch(p, { installing: true, error: null, info: null });
    try {
      patch(p, { info: await api.installCli(p) });
      await refresh();
    } catch (e) {
      patch(p, { error: errorMessage(e) });
    } finally {
      patch(p, { installing: false });
    }
  };

  const login = (p: Provider) =>
    api
      .openCliLogin(p)
      .then(() => patch(p, { info: "Connecte-toi dans la fenêtre qui s'est ouverte, puis reviens cliquer sur « Vérifier ».", error: null }))
      .catch((e) => patch(p, { error: errorMessage(e) }));

  const test = async (p: Provider) => {
    patch(p, { testing: true, error: null });
    try {
      await api.testCli(p);
      patch(p, { ready: true, info: null });
    } catch (e) {
      const msg = errorMessage(e);
      patch(p, { error: /auth|login|connect|sign|401|403/i.test(msg) ? "Pas encore connecté : clique sur « Ouvrir la connexion » et termine l'authentification." : msg });
    } finally {
      patch(p, { testing: false });
    }
  };

  const anyReady = st.claude.ready || st.gemini.ready;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.02 }} className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-ink-950/85 p-8 backdrop-blur-2xl">
      <div className="ambient">
        <span />
        <span />
        <span />
      </div>
      <div className="relative w-full max-w-3xl">
        <div className="mb-10 flex flex-col items-center gap-4 text-center">
          <motion.img
            src={logo}
            alt=""
            className="h-20 w-20 drop-shadow-[0_12px_40px_rgba(217,119,87,0.5)]"
            initial={{ scale: 0, rotate: -90 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ type: "spring", stiffness: 140, damping: 12 }}
          />
          <h1 className="font-serif text-4xl">
            <Typewriter text="Bienvenue dans Claudio." onDone={() => setTyped(true)} />
          </h1>
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: typed ? 1 : 0 }} className="max-w-lg text-sm text-ink-400">
            Branche tes abonnements une seule fois : Claude et Gemini répondront ensemble, sans clé API ni facturation à l'usage.
          </motion.p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {(["claude", "gemini"] as Provider[]).map((p, i) => (
            <ProviderCard key={p} p={p} status={status} state={st[p]} onInstall={() => install(p)} onLogin={() => login(p)} onTest={() => test(p)} delay={0.4 + i * 0.12} />
          ))}
        </div>

        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.8 }} className="mt-8 flex items-center gap-3">
          <button onClick={refresh} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs text-ink-400 hover:bg-white/5 hover:text-ink-100">
            <RotateCcw size={13} /> Revérifier
          </button>
          <button onClick={onUseKeys} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs text-ink-400 hover:bg-white/5 hover:text-ink-100">
            <KeyRound size={13} /> J'ai plutôt des clés API
          </button>
          <motion.button
            whileHover={anyReady ? { scale: 1.04 } : undefined}
            whileTap={anyReady ? { scale: 0.97 } : undefined}
            disabled={!anyReady}
            onClick={() => onDone({ claude: st.claude.ready, gemini: st.gemini.ready })}
            className="ml-auto inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-claude via-fusion to-gemini px-6 py-3 text-sm font-semibold text-ink-950 shadow-xl disabled:opacity-35"
          >
            <Sparkles size={16} /> {st.claude.ready && st.gemini.ready ? "C'est parti !" : anyReady ? "Commencer avec une seule IA" : "Connecte au moins une IA"} <ArrowRight size={16} />
          </motion.button>
        </motion.div>
      </div>
    </motion.div>
  );
}
