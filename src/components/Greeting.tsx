import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BookOpenCheck, FileSearch, HardDrive, Scale, ShieldCheck, Sparkles } from "lucide-react";
import logoUrl from "../assets/logo.png";

/** Messages d'accueil selon l'heure (un tiré au hasard à chaque nouvelle conversation). */
const GREETINGS: { from: number; to: number; lines: string[] }[] = [
  {
    from: 5,
    to: 11,
    lines: [
      "Bonjour, on attaque quel item ce matin ?",
      "Bonjour ! Prêt pour une session de révision ?",
      "Café, cours, Claudio. On commence par quoi ?",
      "Le cerveau est frais : on s'attaque au plus dur ?",
      "Bien dormi ? On consolide ce que tu as vu hier.",
      "Premier objectif de la journée ?",
      "Matinée studieuse en vue. Par où on commence ?",
    ],
  },
  {
    from: 11,
    to: 14,
    lines: [
      "Un petit QCM avant de manger ?",
      "Midi : le bon moment pour une fiche réflexe.",
      "On fait le point sur quel cours ?",
      "Pause déj' ou dernière notion avant ?",
      "Dix minutes de flashcards, ça te tente ?",
    ],
  },
  {
    from: 14,
    to: 18,
    lines: [
      "Bon après-midi, qu'est-ce qu'on explore ?",
      "On révise quoi cet après-midi ?",
      "Une notion à éclaircir ? Je t'écoute.",
      "Coup de mou ? Un cas clinique pour se réveiller.",
      "Qu'est-ce qui te résiste en ce moment ?",
      "On transforme un cours en fiche ?",
    ],
  },
  {
    from: 18,
    to: 22,
    lines: [
      "Bonsoir, qu'est-ce qu'on explore ?",
      "Bonsoir ! Quelle matière ce soir ?",
      "On termine la journée par quelques flashcards ?",
      "Qu'as-tu appris aujourd'hui ? On le fixe.",
      "Dernière ligne droite de la journée. On y va ?",
    ],
  },
  {
    from: 22,
    to: 29,
    lines: [
      "Encore debout ? On révise quoi cette nuit ?",
      "La nuit porte conseil… les flashcards aussi.",
      "Session nocturne : on garde le cap.",
      "Une dernière question avant de dormir ?",
      "Le sommeil fixe la mémoire : on fait court ?",
    ],
  },
];

/** Ce que Claudio sait de ta journée, pour une salutation qui tombe juste. */
export interface GreetingContext {
  dueCount?: number;
  /** Prochain examen dans les 14 jours. */
  exam?: { title: string; days: number } | null;
  /** Prochaine séance prévue aujourd'hui, pas encore faite. */
  session?: { title: string; start: string | null } | null;
}

function contextLines(c: GreetingContext): string[] {
  const out: string[] = [];
  const n = c.dueCount ?? 0;
  if (n > 0) out.push(n === 1 ? "Une carte t'attend. On la règle ?" : `${n} cartes t'attendent aujourd'hui.`);
  if (c.exam) {
    const { title, days } = c.exam;
    out.push(days === 0 ? `Examen de ${title} aujourd'hui : on révise l'essentiel ?` : days === 1 ? `Examen de ${title} demain. Dernier tour ?` : `Examen de ${title} dans ${days} jours.`);
  }
  if (c.session) out.push(c.session.start ? `Prêt pour ta séance de ${c.session.start.replace(":", "h")} ?` : `Au programme : ${c.session.title}.`);
  return out;
}

export function pickGreeting(ctx?: GreetingContext): string {
  const h = new Date().getHours();
  const hour = h < 5 ? h + 24 : h;
  const slot = GREETINGS.find((g) => hour >= g.from && hour < g.to) ?? GREETINGS[2];
  const ctxLines = ctx ? contextLines(ctx) : [];
  // Une fois sur deux, une phrase liée à ta journée (quand il y en a une).
  const pool = ctxLines.length && Math.random() < 0.5 ? ctxLines : slot.lines;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** Texte qui s'écrit lettre par lettre, avec un léger rythme humain et un curseur clignotant. */
export function Typewriter({ text, speed = 38, onDone, className }: { text: string; speed?: number; onDone?: () => void; className?: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      i += 1;
      setN(i);
      if (i >= text.length) {
        onDone?.();
        return;
      }
      const ch = text[i - 1];
      const pause = ch === "," ? 220 : ch === "." || ch === "?" || ch === "!" ? 320 : 0;
      timer = setTimeout(tick, speed + Math.random() * speed * 0.8 + pause);
    };
    timer = setTimeout(tick, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return (
    <span className={className}>
      {text.slice(0, n)}
      <span className="ml-0.5 inline-block h-[0.9em] w-[3px] translate-y-[0.1em] rounded-full bg-claude align-baseline animate-pulse-soft" />
    </span>
  );
}

const TRUST = [
  { icon: Scale, text: "Chaque réponse est recoupée par deux IA indépendantes." },
  { icon: ShieldCheck, text: "Les posologies et valeurs seuils divergentes sont signalées en rouge." },
  { icon: FileSearch, text: "Les sources de ton polycopié sont citées page par page." },
  { icon: BookOpenCheck, text: "Ce qui ne vient pas de ton cours est marqué « Hors polycopié »." },
  { icon: HardDrive, text: "Tes PDF, fiches et cartes restent stockés sur ton PC." },
  { icon: Sparkles, text: "Ta répétition espacée s'adapte à ta mémoire (FSRS)." },
];

/** Messages de confiance qui défilent doucement. */
export function TrustTicker({ className = "" }: { className?: string }) {
  const [i, setI] = useState(() => Math.floor(Math.random() * TRUST.length));
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % TRUST.length), 4200);
    return () => clearInterval(t);
  }, []);
  const item = TRUST[i];
  const Icon = item.icon;
  return (
    <div className={`relative h-6 overflow-hidden ${className}`}>
      <AnimatePresence mode="wait">
        <motion.div
          key={i}
          initial={{ y: 14, opacity: 0, filter: "blur(4px)" }}
          animate={{ y: 0, opacity: 1, filter: "blur(0px)" }}
          exit={{ y: -14, opacity: 0, filter: "blur(4px)" }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="absolute inset-0 flex items-center justify-center gap-2 text-[13px] text-ink-400"
        >
          <Icon size={14} className="text-saver" />
          {item.text}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** Messages d'attente animés pendant qu'une IA réfléchit. */
const THINKING: Record<string, string[]> = {
  claude: ["Claude lit ta question…", "Claude consulte le polycopié…", "Claude structure sa réponse…"],
  gemini: ["Gemini parcourt les extraits…", "Gemini vérifie les références…", "Gemini rédige…"],
  fusion: ["Comparaison des deux réponses…", "Vérification des posologies et des seuils…", "Rédaction de la synthèse…"],
};

const SOURCE_GLOW = { claude: "#d97757", gemini: "#6a9bf4", fusion: "#b08cf5" } as const;

/** Logo Claudio qui pulse pendant que l'IA réfléchit (remplace la roue de chargement). */
export function LogoPulse({ source = "fusion", size = 18 }: { source?: "claude" | "gemini" | "fusion"; size?: number }) {
  const glow = SOURCE_GLOW[source];
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <motion.span
        className="absolute inset-0 rounded-full"
        style={{ background: `radial-gradient(circle, ${glow}88, transparent 70%)` }}
        animate={{ scale: [0.8, 1.7, 0.8], opacity: [0.7, 0, 0.7] }}
        transition={{ repeat: Infinity, duration: 1.6, ease: "easeOut" }}
      />
      <motion.img
        src={logoUrl}
        alt=""
        draggable={false}
        className="relative select-none"
        style={{ width: size, height: size, filter: `drop-shadow(0 0 6px ${glow})` }}
        animate={{ scale: [0.86, 1.06, 0.86], rotate: [0, 18, 0], opacity: [0.7, 1, 0.7] }}
        transition={{ repeat: Infinity, duration: 1.4, ease: "easeInOut" }}
      />
    </span>
  );
}

/** Mention légale affichée dans l'app (accueil, réglages, installateur). */
export const DISCLAIMER =
  "Claudio est un projet indépendant et open source (licence MIT), non affilié à Anthropic ni à Google. Outil d'aide à la révision : il ne remplace ni ton cours ni un avis médical, vérifie toujours les informations importantes.";

export function ThinkingText({ source }: { source: "claude" | "gemini" | "fusion" }) {
  const lines = THINKING[source];
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % lines.length), 2600);
    return () => clearInterval(t);
  }, [lines.length]);
  return (
    <AnimatePresence mode="wait">
      <motion.span
        key={i}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.3 }}
        className="bg-[linear-gradient(90deg,var(--color-ink-500),var(--color-ink-100),var(--color-ink-500))] bg-[length:200%_100%] bg-clip-text text-transparent animate-shimmer"
      >
        {lines[i]}
      </motion.span>
    </AnimatePresence>
  );
}

/** Écran d'accueil d'une nouvelle conversation. `compact` : téléphone (salutation seule, plus petite). */
export function Hero({ subtitle, compact = false, context }: { subtitle?: string; compact?: boolean; context?: Promise<GreetingContext> }) {
  const [greeting, setGreeting] = useState<string | null>(null);
  const [typed, setTyped] = useState(false);
  useEffect(() => {
    let done = false;
    const pick = (c?: GreetingContext) => {
      if (done) return;
      done = true;
      setGreeting(pickGreeting(c));
    };
    // Le contexte a 700 ms pour arriver ; sinon salutation simple, sans attendre.
    const t = setTimeout(() => pick(), 700);
    context?.then(pick, () => pick());
    if (!context) pick();
    return () => clearTimeout(t);
  }, [context]);
  const logo = (
    <motion.img
      src={logoUrl}
      alt=""
      className={`${compact ? "h-12 w-12" : "h-11 w-11"} shrink-0 select-none drop-shadow-[0_6px_18px_rgba(217,119,87,0.35)]`}
      draggable={false}
      initial={{ scale: 0.6, rotate: -25, opacity: 0 }}
      animate={{ scale: 1, rotate: 0, opacity: 1 }}
      transition={{ type: "spring", stiffness: 160, damping: 14 }}
      whileHover={{ rotate: 45, scale: 1.08 }}
    />
  );
  if (compact)
    return (
      <div className="flex flex-col items-center gap-3 px-6 text-center">
        {logo}
        <h2 className="min-h-[1.3em] font-serif text-[26px] leading-tight text-ink-100">{greeting && <Typewriter text={greeting} onDone={() => setTyped(true)} />}</h2>
      </div>
    );
  // Bureau : comme Claude, le logo à gauche de la salutation, sur une ligne.
  return (
    <div className="flex flex-col items-center gap-3 px-4 text-center">
      <div className="flex max-w-3xl items-center justify-center gap-3.5">
        {logo}
        <h2 className="min-h-[1.25em] text-left font-serif text-[38px] leading-tight tracking-[-0.01em] text-ink-100">
          {greeting && <Typewriter text={greeting} onDone={() => setTyped(true)} />}
        </h2>
      </div>
      <motion.div initial={{ opacity: 0, y: 6 }} animate={typed ? { opacity: 1, y: 0 } : {}} transition={{ duration: 0.5 }} className="flex flex-col items-center gap-1.5">
        {subtitle && <p className="max-w-lg text-sm text-ink-400">{subtitle}</p>}
        <TrustTicker className="w-[520px] max-w-[90vw]" />
      </motion.div>
    </div>
  );
}

const DISCLAIMER_KEY = "claudio.disclaimer.seen";

/** Téléphone : la mention légale n'est plus sur l'accueil, on la montre une fois au premier lancement. */
export function DisclaimerOnce() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(DISCLAIMER_KEY) !== "1";
    } catch {
      return false;
    }
  });
  const close = () => {
    try {
      localStorage.setItem(DISCLAIMER_KEY, "1");
    } catch {
      /* stockage indisponible : on la remontrera, tant pis */
    }
    setOpen(false);
  };
  return (
    <AnimatePresence>
      {open && (
        <motion.div key="disclaimer" className="fixed inset-0 z-[70] grid place-items-end bg-black/60 p-3 sm:place-items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            className="safe-bottom w-full max-w-md rounded-2xl border border-white/10 bg-ink-900 p-6 text-center shadow-2xl"
          >
            <img src={logoUrl} alt="" className="mx-auto mb-3 h-12 w-12" draggable={false} />
            <h2 className="mb-2 font-serif text-2xl text-ink-100">Bienvenue sur Claudio</h2>
            <p className="mb-5 text-[15px] leading-relaxed text-ink-300">{DISCLAIMER}</p>
            <button onClick={close} className="min-h-12 w-full rounded-2xl bg-claude text-[15px] font-semibold text-ink-950 active:brightness-90">
              J'ai compris
            </button>
            <p className="mt-3 text-[12.5px] text-ink-500">Tu retrouveras ce texte dans Réglages.</p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
