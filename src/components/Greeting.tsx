import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BookOpenCheck, FileSearch, HardDrive, Scale, ShieldCheck, Sparkles } from "lucide-react";
import logoUrl from "../assets/logo.png";

/** Messages d'accueil selon l'heure (un tiré au hasard à chaque nouvelle conversation). */
const GREETINGS: { from: number; to: number; lines: string[] }[] = [
  { from: 5, to: 11, lines: ["Bonjour, on attaque quel item ce matin ?", "Bonjour ! Prêt pour une session de révision ?", "Café, cours, Claudio. On commence par quoi ?"] },
  { from: 11, to: 14, lines: ["Un petit QCM avant de manger ?", "Midi : le bon moment pour une fiche réflexe.", "On fait le point sur quel cours ?"] },
  { from: 14, to: 18, lines: ["Bon après-midi, qu'est-ce qu'on explore ?", "On révise quoi cet après-midi ?", "Une notion à éclaircir ? Je t'écoute."] },
  { from: 18, to: 22, lines: ["Bonsoir, qu'est-ce qu'on explore ?", "Bonsoir ! Quelle matière ce soir ?", "On termine la journée par quelques flashcards ?"] },
  { from: 22, to: 29, lines: ["Encore debout ? On révise quoi cette nuit ?", "La nuit porte conseil… les flashcards aussi.", "Session nocturne : on garde le cap."] },
];

export function pickGreeting(): string {
  const h = new Date().getHours();
  const hour = h < 5 ? h + 24 : h;
  const slot = GREETINGS.find((g) => hour >= g.from && hour < g.to) ?? GREETINGS[2];
  return slot.lines[Math.floor(Math.random() * slot.lines.length)];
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

/** Écran d'accueil d'une nouvelle conversation. */
export function Hero({ subtitle }: { subtitle?: string }) {
  const greeting = useMemo(() => pickGreeting(), []);
  const [typed, setTyped] = useState(false);
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <motion.img
        src={logoUrl}
        alt=""
        className="h-16 w-16 select-none drop-shadow-[0_10px_30px_rgba(217,119,87,0.35)]"
        draggable={false}
        initial={{ scale: 0.6, rotate: -25, opacity: 0 }}
        animate={{ scale: 1, rotate: 0, opacity: 1 }}
        transition={{ type: "spring", stiffness: 160, damping: 14 }}
        whileHover={{ rotate: 45, scale: 1.08 }}
      />
      <h2 className="min-h-[1.3em] font-serif text-[34px] leading-tight text-ink-100">
        <Typewriter text={greeting} onDone={() => setTyped(true)} />
      </h2>
      <motion.div initial={{ opacity: 0, y: 6 }} animate={typed ? { opacity: 1, y: 0 } : {}} transition={{ duration: 0.5 }} className="flex flex-col items-center gap-3">
        {subtitle && <p className="max-w-md text-sm text-ink-400">{subtitle}</p>}
        <TrustTicker className="w-[520px] max-w-[90vw]" />
        <p className="max-w-md text-[10.5px] leading-relaxed text-ink-600">{DISCLAIMER}</p>
      </motion.div>
    </div>
  );
}
