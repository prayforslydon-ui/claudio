import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertTriangle, ArrowRight, Check, ChevronDown, Loader2, Minus, Monitor, Orbit, Rocket, RotateCcw, Sparkles, SquareTerminal, X } from "lucide-react";
import logo from "./assets/logo.png";

type StepId = "claudio" | "claude" | "agy" | "desktop";
type StepState = "pending" | "active" | "done" | "skipped" | "error";
type Stage = "intro" | "install" | "done";
type Status = { claudio: boolean; claude: boolean; agy: boolean; payload_mb: number; install_dir: string };

const STEPS: { id: StepId; label: string; sub: string; color: string }[] = [
  { id: "claudio", label: "Claudio", sub: "Application et studio de révision", color: "#b08cf5" },
  { id: "claude", label: "Claude Code", sub: "Connexion à ton abonnement Claude", color: "#d97757" },
  { id: "agy", label: "Antigravity CLI", sub: "Gemini avec ton compte Google", color: "#6a9bf4" },
  { id: "desktop", label: "Bureau", sub: "Raccourci et dernières touches", color: "#5fbf8f" },
];

const errorText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e));

// ---------------------------------------------------------------------------
// Emblèmes (originaux — pas les logos des éditeurs)
// ---------------------------------------------------------------------------

function Emblem({ id, size = 48 }: { id: StepId; size?: number }) {
  const r = Math.round(size * 0.28);
  if (id === "claudio") return <img src={logo} alt="" draggable={false} style={{ width: size, height: size }} className="drop-shadow-[0_8px_24px_rgba(217,119,87,0.45)]" />;
  const styles: Record<Exclude<StepId, "claudio">, { bg: string; Icon: typeof Orbit }> = {
    claude: { bg: "linear-gradient(140deg, #f0997b, #d97757 45%, #a8482d)", Icon: SquareTerminal },
    agy: { bg: "linear-gradient(140deg, #8fb6ff, #6a9bf4 40%, #7c5cf0)", Icon: Orbit },
    desktop: { bg: "linear-gradient(140deg, #8be0b5, #5fbf8f 45%, #2f8a62)", Icon: Monitor },
  };
  const { bg, Icon } = styles[id];
  return (
    <span
      className="relative grid shrink-0 place-items-center overflow-hidden text-white shadow-lg"
      style={{ width: size, height: size, borderRadius: r, background: bg, boxShadow: "inset 0 1px 0 rgba(255,255,255,.35), 0 10px 30px -8px rgba(0,0,0,.6)" }}
    >
      <span className="absolute inset-x-0 top-0 h-1/2 bg-white/15" style={{ borderRadius: `${r}px ${r}px 50% 50%` }} />
      <Icon size={size * 0.5} strokeWidth={1.8} className="relative drop-shadow" />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Effets
// ---------------------------------------------------------------------------

function Burst({ color, count = 18, distance = 110 }: { color: string; count?: number; distance?: number }) {
  const parts = useMemo(
    () => Array.from({ length: count }, (_, i) => ({ a: (i / count) * Math.PI * 2 + Math.random() * 0.3, d: distance * (0.6 + Math.random() * 0.6), s: 3 + Math.random() * 5 })),
    [count, distance],
  );
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2">
      {parts.map((p, i) => (
        <motion.span
          key={i}
          className="absolute rounded-full"
          style={{ width: p.s, height: p.s, background: color, boxShadow: `0 0 10px ${color}` }}
          initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
          animate={{ x: Math.cos(p.a) * p.d, y: Math.sin(p.a) * p.d, opacity: 0, scale: 0.3 }}
          transition={{ duration: 0.9, ease: [0.2, 0.8, 0.3, 1] }}
        />
      ))}
    </div>
  );
}

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 70 }, (_, i) => ({
        x: (Math.random() - 0.5) * 900,
        y: 300 + Math.random() * 200,
        up: -160 - Math.random() * 220,
        r: Math.random() * 900 - 450,
        c: ["#d97757", "#6a9bf4", "#b08cf5", "#5fbf8f", "#fbbf24"][i % 5],
        d: 1.6 + Math.random() * 1.2,
        delay: Math.random() * 0.25,
      })),
    [],
  );
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/3 z-0">
      {pieces.map((p, i) => (
        <motion.span
          key={i}
          className="absolute h-3 w-1.5 rounded-sm"
          style={{ background: p.c }}
          initial={{ x: 0, y: 0, rotate: 0, opacity: 1 }}
          animate={{ x: p.x, y: [0, p.up, p.y], rotate: p.r, opacity: [1, 1, 0] }}
          transition={{ duration: p.d, delay: p.delay, ease: "easeOut" }}
        />
      ))}
    </div>
  );
}

function Typewriter({ text, speed = 34, className }: { text: string; speed?: number; className?: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    const t = setInterval(() => setN((x) => (x >= text.length ? (clearInterval(t), x) : x + 1)), speed);
    return () => clearInterval(t);
  }, [text, speed]);
  return (
    <span className={className}>
      {text.slice(0, n)}
      <motion.span animate={{ opacity: [1, 0, 1] }} transition={{ repeat: Infinity, duration: 1 }} className="ml-0.5 inline-block h-[0.95em] w-[3px] translate-y-[0.12em] rounded-full bg-claude" />
    </span>
  );
}

/** Logo Claudio avec ondes et particules en orbite. */
function HeroLogo({ size = 132 }: { size?: number }) {
  return (
    <div className="relative grid place-items-center" style={{ width: size * 2, height: size * 2 }}>
      {["#d97757", "#b08cf5", "#6a9bf4"].map((c, i) => (
        <motion.span
          key={c}
          className="absolute rounded-full border-2"
          style={{ width: size, height: size, borderColor: c }}
          initial={{ scale: 0.7, opacity: 0 }}
          animate={{ scale: [0.7, 1.9], opacity: [0.55, 0] }}
          transition={{ repeat: Infinity, duration: 3, delay: 0.8 + i, ease: "easeOut" }}
        />
      ))}
      <motion.div className="absolute inset-0" animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 24, ease: "linear" }}>
        {Array.from({ length: 14 }, (_, i) => {
          const a = (i / 14) * Math.PI * 2;
          const rr = size * 0.88;
          return (
            <motion.span
              key={i}
              className="absolute left-1/2 top-1/2 h-1.5 w-1.5 rounded-full"
              style={{ x: Math.cos(a) * rr, y: Math.sin(a) * rr, background: ["#d97757", "#b08cf5", "#6a9bf4"][i % 3] }}
              initial={{ opacity: 0, scale: 0 }}
              animate={{ opacity: [0.2, 0.9, 0.2], scale: 1 }}
              transition={{ opacity: { repeat: Infinity, duration: 2.4, delay: i * 0.15 }, scale: { delay: 0.9 + i * 0.04 } }}
            />
          );
        })}
      </motion.div>
      <motion.div
        className="absolute rounded-full"
        style={{ width: size * 1.1, height: size * 1.1, background: "radial-gradient(circle, rgba(217,119,87,.35), transparent 70%)" }}
        animate={{ scale: [1, 1.12, 1], opacity: [0.7, 1, 0.7] }}
        transition={{ repeat: Infinity, duration: 3.2 }}
      />
      <motion.img
        src={logo}
        alt="Claudio"
        draggable={false}
        style={{ width: size, height: size }}
        className="relative drop-shadow-[0_18px_50px_rgba(217,119,87,0.55)]"
        initial={{ scale: 0, rotate: -200, filter: "blur(12px)" }}
        animate={{ scale: 1, rotate: 0, filter: "blur(0px)" }}
        transition={{ type: "spring", stiffness: 90, damping: 13, delay: 0.15 }}
        whileHover={{ rotate: 45, scale: 1.06 }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Application
// ---------------------------------------------------------------------------

export default function App() {
  const [stage, setStage] = useState<Stage>("intro");
  const [status, setStatus] = useState<Status | null>(null);
  const [states, setStates] = useState<Record<StepId, StepState>>({ claudio: "pending", claude: "pending", agy: "pending", desktop: "pending" });
  const [current, setCurrent] = useState<StepId>("claudio");
  const [lastLine, setLastLine] = useState<Record<string, string>>({});
  const [log, setLog] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [error, setError] = useState<{ step: StepId; msg: string } | null>(null);
  const [shortcut, setShortcut] = useState(true);
  const [launch, setLaunch] = useState(true);
  const [burstKey, setBurstKey] = useState<{ id: StepId; n: number } | null>(null);
  const runningRef = useRef(false);

  useEffect(() => {
    invoke<Status>("check_status").then(setStatus).catch(() => {});
    const sub = listen<{ step: string; line: string }>("setup:log", ({ payload }) => {
      setLastLine((l) => ({ ...l, [payload.step]: payload.line }));
      setLog((l) => [...l.slice(-300), `[${payload.step}] ${payload.line}`]);
    });
    return () => {
      sub.then((un) => un());
    };
  }, []);

  const mark = (id: StepId, s: StepState) => setStates((x) => ({ ...x, [id]: s }));

  const runFrom = async (start: StepId) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setError(null);
    const order: StepId[] = ["claudio", "claude", "agy", "desktop"];
    for (const id of order.slice(order.indexOf(start))) {
      setCurrent(id);
      mark(id, "active");
      // Laisse l'emblème « apparaître » avant de commencer le travail.
      await new Promise((r) => setTimeout(r, 650));
      try {
        if (id === "desktop") {
          await invoke("finish", { shortcut, launch: false });
          mark(id, "done");
        } else {
          const res = await invoke<string>("install_step", { step: id });
          mark(id, res === "déjà installé" ? "skipped" : "done");
        }
        setBurstKey({ id, n: Date.now() });
        await new Promise((r) => setTimeout(r, 700));
      } catch (e) {
        mark(id, "error");
        setError({ step: id, msg: errorText(e) });
        runningRef.current = false;
        return;
      }
    }
    runningRef.current = false;
    setStage("done");
  };

  const skip = (id: StepId) => {
    mark(id, "skipped");
    const order: StepId[] = ["claudio", "claude", "agy", "desktop"];
    const next = order[order.indexOf(id) + 1];
    setError(null);
    if (next) runFrom(next);
    else setStage("done");
  };

  const doneCount = Object.values(states).filter((s) => s === "done" || s === "skipped").length;
  const progress = Math.min(1, (doneCount + (states[current] === "active" ? 0.5 : 0)) / STEPS.length);
  const step = STEPS.find((s) => s.id === current)!;
  const win = getCurrentWindow();

  return (
    <div className="h-full p-2">
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 160, damping: 20 }}
        className="window relative flex h-full flex-col overflow-hidden rounded-[26px]"
      >
        <span className="orb left-[-10%] top-[-20%] h-72 w-72 bg-claude" />
        <span className="orb bottom-[-25%] right-[-10%] h-80 w-80 bg-gemini" style={{ animationDelay: "-6s" }} />

        {/* Barre de titre */}
        <div data-tauri-drag-region className="relative z-20 flex h-11 shrink-0 items-center gap-2 px-4">
          <img src={logo} alt="" className="pointer-events-none h-5 w-5" />
          <span data-tauri-drag-region className="text-xs font-medium text-ink-400">
            Installation de Claudio
          </span>
          <div className="ml-auto flex">
            <button onClick={() => win.minimize()} className="grid h-8 w-9 place-items-center rounded-lg text-ink-400 hover:bg-white/10 hover:text-ink-100">
              <Minus size={15} />
            </button>
            <button
              onClick={() => {
                if (runningRef.current && !window.confirm("Une installation est en cours. Quitter quand même ?")) return;
                win.close();
              }}
              className="grid h-8 w-9 place-items-center rounded-lg text-ink-400 hover:bg-red-500/80 hover:text-white"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="relative z-10 min-h-0 flex-1">
          <AnimatePresence mode="wait">
            {/* ------------------------------ Accueil ------------------------------ */}
            {stage === "intro" && (
              <motion.div key="intro" exit={{ opacity: 0, scale: 0.97, filter: "blur(6px)" }} transition={{ duration: 0.35 }} className="flex h-full items-center gap-4 px-10 pb-8">
                <div className="-ml-6 shrink-0">
                  <HeroLogo />
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="flex font-serif text-[56px] leading-none tracking-tight">
                    {"Claudio".split("").map((ch, i) => (
                      <motion.span
                        key={i}
                        initial={{ y: 40, opacity: 0, filter: "blur(8px)" }}
                        animate={{ y: 0, opacity: 1, filter: "blur(0px)" }}
                        transition={{ delay: 0.55 + i * 0.06, type: "spring", stiffness: 200, damping: 16 }}
                      >
                        {ch}
                      </motion.span>
                    ))}
                  </h1>
                  <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.1 }} className="mt-3 min-h-[1.5em] text-[15px] text-ink-300">
                    <Typewriter text="Claude et Gemini, réunis pour tes révisions de médecine." />
                  </motion.p>

                  <motion.div
                    initial="h"
                    animate="s"
                    variants={{ h: {}, s: { transition: { staggerChildren: 0.08, delayChildren: 1.5 } } }}
                    className="mt-6 flex flex-wrap gap-2"
                  >
                    {["Réponses fusionnées et vérifiées", "Flashcards FSRS & QCM", "Tes abonnements, sans clé API"].map((t) => (
                      <motion.span key={t} variants={{ h: { opacity: 0, y: 8 }, s: { opacity: 1, y: 0 } }} className="glass rounded-full px-3 py-1.5 text-xs text-ink-300">
                        {t}
                      </motion.span>
                    ))}
                  </motion.div>

                  <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.9 }} className="mt-7 space-y-2.5">
                    {[
                      { v: shortcut, set: setShortcut, label: "Créer un raccourci sur le Bureau" },
                      { v: launch, set: setLaunch, label: "Lancer Claudio à la fin" },
                    ].map((o) => (
                      <button key={o.label} onClick={() => o.set(!o.v)} className="flex items-center gap-3 text-sm text-ink-300 hover:text-ink-100">
                        <span className={`flex h-5 w-9 items-center rounded-full p-0.5 transition ${o.v ? "bg-claude" : "bg-ink-700"}`}>
                          <motion.span layout className={`h-4 w-4 rounded-full bg-white shadow ${o.v ? "ml-auto" : ""}`} />
                        </span>
                        {o.label}
                      </button>
                    ))}
                  </motion.div>

                  <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 2.1 }} className="mt-8 flex items-center gap-5">
                    <motion.button
                      whileHover={{ scale: 1.05 }}
                      whileTap={{ scale: 0.96 }}
                      onClick={() => {
                        setStage("install");
                        runFrom("claudio");
                      }}
                      className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-claude via-fusion to-gemini px-7 py-3.5 text-[15px] font-semibold text-ink-950 shadow-[0_12px_40px_-10px_rgba(217,119,87,0.8)]"
                    >
                      <span className="shimmer absolute inset-0" />
                      <span className="relative flex items-center gap-2">
                        <Sparkles size={17} /> Installer Claudio <ArrowRight size={17} />
                      </span>
                    </motion.button>
                    <span className="text-[11px] leading-relaxed text-ink-500">
                      Dans {status?.install_dir ?? "ton profil"}
                      <br />
                      {status ? `${status.payload_mb.toFixed(1)} Mo + outils officiels` : ""} · sans droits administrateur
                    </span>
                  </motion.div>
                </div>
              </motion.div>
            )}

            {/* ---------------------------- Installation ---------------------------- */}
            {stage === "install" && (
              <motion.div key="install" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, filter: "blur(6px)" }} className="flex h-full flex-col px-8 pb-6">
                <div className="flex min-h-0 flex-1 gap-6">
                  {/* Scène : l'emblème de l'étape en cours apparaît */}
                  <div className="glass relative flex flex-[1.15] flex-col items-center justify-center overflow-hidden rounded-3xl">
                    <AnimatePresence mode="wait">
                      <motion.div
                        key={current}
                        initial={{ opacity: 0, scale: 0, rotate: -140, y: 50 }}
                        animate={{ opacity: 1, scale: 1, rotate: 0, y: 0 }}
                        exit={{ opacity: 0, scale: 0.5, y: -40, filter: "blur(8px)" }}
                        transition={{ type: "spring", stiffness: 170, damping: 15 }}
                        className="relative grid place-items-center"
                      >
                        {states[current] === "active" && (
                          <span className="ring-spin absolute h-[170px] w-[170px] rounded-full" style={{ ["--ring" as never]: step.color }} />
                        )}
                        <motion.span
                          className="absolute h-40 w-40 rounded-full"
                          style={{ background: `radial-gradient(circle, ${step.color}55, transparent 70%)` }}
                          animate={{ scale: [1, 1.18, 1] }}
                          transition={{ repeat: Infinity, duration: 2.2 }}
                        />
                        <motion.div animate={states[current] === "active" ? { y: [0, -6, 0] } : {}} transition={{ repeat: Infinity, duration: 2.4, ease: "easeInOut" }}>
                          <Emblem id={current} size={104} />
                        </motion.div>
                        {burstKey?.id === current && <Burst key={burstKey.n} color={step.color} />}
                        <AnimatePresence>
                          {(states[current] === "done" || states[current] === "skipped") && (
                            <motion.span
                              initial={{ scale: 0 }}
                              animate={{ scale: 1 }}
                              exit={{ scale: 0 }}
                              transition={{ type: "spring", stiffness: 400, damping: 14 }}
                              className="absolute -bottom-2 -right-2 grid h-9 w-9 place-items-center rounded-full bg-saver text-ink-950 shadow-lg"
                            >
                              <Check size={20} strokeWidth={3} />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </motion.div>
                    </AnimatePresence>

                    <motion.h2 key={`t-${current}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-10 font-serif text-2xl">
                      {step.label}
                    </motion.h2>
                    <p className="mt-1 text-sm text-ink-400">{step.sub}</p>
                    <div className="mt-4 h-5 w-full overflow-hidden px-6 text-center">
                      <AnimatePresence mode="wait">
                        <motion.p
                          key={lastLine[current] ?? "…"}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          className="truncate font-mono text-[11.5px] text-ink-500"
                        >
                          {lastLine[current] ?? "Préparation…"}
                        </motion.p>
                      </AnimatePresence>
                    </div>
                  </div>

                  {/* Liste des étapes */}
                  <div className="flex flex-1 flex-col justify-center">
                    {STEPS.map((s, i) => {
                      const st = states[s.id];
                      return (
                        <div key={s.id} className="relative">
                          {i > 0 && (
                            <span className="absolute -top-4 left-[22px] h-4 w-0.5 overflow-hidden rounded bg-ink-700">
                              <motion.span className="block w-full bg-saver" animate={{ height: st !== "pending" ? "100%" : "0%" }} transition={{ duration: 0.5 }} />
                            </span>
                          )}
                          <motion.div
                            initial={{ opacity: 0, x: 24 }}
                            animate={{ opacity: st === "pending" ? 0.45 : 1, x: 0, scale: st === "active" ? 1.03 : 1 }}
                            transition={{ delay: i * 0.08, type: "spring", stiffness: 200, damping: 20 }}
                            className={`mb-4 flex items-center gap-3.5 rounded-2xl p-2.5 ${st === "active" ? "glass" : ""}`}
                          >
                            <motion.span animate={st === "active" ? { rotate: [0, -8, 8, 0] } : {}} transition={{ repeat: Infinity, duration: 2.5 }}>
                              <Emblem id={s.id} size={44} />
                            </motion.span>
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-medium">{s.label}</div>
                              <div className="truncate text-[11.5px] text-ink-500">
                                {st === "skipped" ? "Déjà présent — conservé" : st === "error" ? "Erreur" : s.sub}
                              </div>
                            </div>
                            <span className="grid h-7 w-7 place-items-center">
                              {st === "active" && <Loader2 size={18} className="animate-spin" style={{ color: s.color }} />}
                              {(st === "done" || st === "skipped") && (
                                <motion.span initial={{ scale: 0, rotate: -90 }} animate={{ scale: 1, rotate: 0 }} className="grid h-6 w-6 place-items-center rounded-full bg-saver text-ink-950">
                                  <Check size={14} strokeWidth={3} />
                                </motion.span>
                              )}
                              {st === "error" && <AlertTriangle size={18} className="text-red-400" />}
                              {st === "pending" && <span className="h-2 w-2 rounded-full bg-ink-700" />}
                            </span>
                          </motion.div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <AnimatePresence>
                  {error && (
                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mt-4 flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-3 text-sm">
                      <AlertTriangle size={17} className="mt-0.5 shrink-0 text-red-300" />
                      <span className="min-w-0 flex-1 break-words text-red-100">{error.msg}</span>
                      <button onClick={() => runFrom(error.step)} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs hover:bg-white/20">
                        <RotateCcw size={13} /> Réessayer
                      </button>
                      {error.step !== "claudio" && (
                        <button onClick={() => skip(error.step)} className="shrink-0 rounded-lg px-3 py-1.5 text-xs text-ink-300 hover:bg-white/10">
                          Ignorer
                        </button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="mt-4">
                  <div className="mb-1.5 flex items-center text-[11px] text-ink-500">
                    <span>{Math.round(progress * 100)} %</span>
                    <button onClick={() => setShowLog((v) => !v)} className="ml-auto inline-flex items-center gap-1 hover:text-ink-200">
                      Détails <motion.span animate={{ rotate: showLog ? 180 : 0 }}><ChevronDown size={12} /></motion.span>
                    </button>
                  </div>
                  <div className="relative h-2 overflow-hidden rounded-full bg-white/5">
                    <motion.div className="h-full rounded-full bg-gradient-to-r from-fusion via-claude to-gemini" animate={{ width: `${progress * 100}%` }} transition={{ type: "spring", stiffness: 60, damping: 18 }} />
                    <span className="shimmer absolute inset-0 opacity-40" />
                  </div>
                  <AnimatePresence>
                    {showLog && (
                      <motion.pre initial={{ height: 0, opacity: 0 }} animate={{ height: 110, opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="mt-2 overflow-y-auto rounded-xl bg-black/40 p-3 font-mono text-[10.5px] leading-relaxed text-ink-400 select-text">
                        {log.slice(-60).join("\n") || "En attente…"}
                      </motion.pre>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}

            {/* -------------------------------- Fin -------------------------------- */}
            {stage === "done" && (
              <motion.div key="done" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="relative flex h-full flex-col items-center justify-center px-10 pb-10 text-center">
                <Confetti />
                <div className="relative">
                  <HeroLogo size={96} />
                  <motion.span
                    initial={{ scale: 0, rotate: -120 }}
                    animate={{ scale: 1, rotate: 0 }}
                    transition={{ delay: 0.6, type: "spring", stiffness: 300, damping: 12 }}
                    className="absolute bottom-10 right-10 grid h-11 w-11 place-items-center rounded-full bg-saver text-ink-950 shadow-[0_0_30px_rgba(95,191,143,.6)]"
                  >
                    <Check size={24} strokeWidth={3} />
                  </motion.span>
                </div>
                <h1 className="-mt-4 font-serif text-4xl">
                  <Typewriter text="Claudio est prêt." speed={55} />
                </h1>
                <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.2 }} className="mt-3 max-w-md text-sm text-ink-400">
                  Au premier lancement, connecte ton compte Claude et ton compte Google en deux clics : ensuite, il n'y a plus qu'à poser ta question.
                </motion.p>
                <p className="mt-2 max-w-md text-[10.5px] leading-relaxed text-ink-500">
                  Projet indépendant et open source (licence MIT), non affilié à Anthropic ni à Google. Claude Code et Antigravity CLI sont téléchargés depuis les sites officiels de leurs éditeurs ;
                  chacun s'utilise avec ton propre compte, selon ses conditions.
                </p>
                <motion.div initial="h" animate="s" variants={{ h: {}, s: { transition: { staggerChildren: 0.08, delayChildren: 1.4 } } }} className="mt-6 flex gap-2">
                  {STEPS.map((s) => (
                    <motion.span key={s.id} variants={{ h: { opacity: 0, y: 8, scale: 0.9 }, s: { opacity: 1, y: 0, scale: 1 } }} className="glass flex items-center gap-2 rounded-full py-1 pl-1 pr-3 text-xs">
                      <Emblem id={s.id} size={22} />
                      {s.label}
                      <span className={states[s.id] === "skipped" ? "text-ink-500" : "text-saver"}>{states[s.id] === "skipped" ? "conservé" : "✓"}</span>
                    </motion.span>
                  ))}
                </motion.div>
                <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.8 }} className="mt-8 flex gap-3">
                  <button onClick={() => win.close()} className="rounded-2xl px-5 py-3 text-sm text-ink-300 hover:bg-white/10">
                    Fermer
                  </button>
                  <motion.button
                    whileHover={{ scale: 1.05 }}
                    whileTap={{ scale: 0.96 }}
                    onClick={async () => {
                      try {
                        await invoke("finish", { shortcut, launch: true });
                        win.close();
                      } catch (e) {
                        setError({ step: "desktop", msg: errorText(e) });
                      }
                    }}
                    className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-claude via-fusion to-gemini px-7 py-3 text-[15px] font-semibold text-ink-950 shadow-[0_12px_40px_-10px_rgba(217,119,87,0.8)]"
                  >
                    <span className="shimmer absolute inset-0" />
                    <span className="relative flex items-center gap-2">
                      <Rocket size={17} /> {launch ? "Lancer Claudio" : "Ouvrir Claudio"}
                    </span>
                  </motion.button>
                </motion.div>
                {error && <p className="mt-4 text-xs text-red-300">{error.msg}</p>}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
}
