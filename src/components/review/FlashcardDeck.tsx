import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, FileText, PartyPopper, RotateCcw } from "lucide-react";
import { api, errorMessage } from "../../lib/api";
import type { Card } from "../../lib/types";
import { Markdown } from "../Markdown";

export function formatInterval(ms: number): string {
  const min = ms / 60000;
  if (min < 60) return `${Math.max(1, Math.round(min))} min`;
  const h = min / 60;
  if (h < 24) return `${Math.round(h)} h`;
  const d = h / 24;
  if (d < 30) return `${Math.round(d)} j`;
  if (d < 365) return `${Math.round(d / 30)} mois`;
  return `${(d / 365).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} an`;
}

/** {{trou}} → :gap[trou] (recto) ou :fill[trou] (verso). */
export function clozeMarkdown(text: string, reveal: boolean): string {
  return text.replace(/\{\{(.+?)\}\}/g, (_, inner: string) => (reveal ? `:fill[${inner.replace(/[[\]]/g, "")}]` : `:gap[${inner.replace(/[[\]]/g, "")}]`));
}

const RATINGS = [
  { r: 1 as const, label: "À revoir", key: "1", cls: "bg-red-500/15 text-red-300 hover:bg-red-500/25 ring-red-500/30" },
  { r: 2 as const, label: "Difficile", key: "2", cls: "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 ring-amber-500/30" },
  { r: 3 as const, label: "Bien", key: "3", cls: "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 ring-emerald-500/30" },
  { r: 4 as const, label: "Facile", key: "4", cls: "bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 ring-sky-500/30" },
];

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 46 }, (_, i) => ({
        id: i,
        x: (Math.random() - 0.5) * 700,
        y: -200 - Math.random() * 260,
        r: Math.random() * 720 - 360,
        c: ["#d97757", "#6a9bf4", "#b08cf5", "#5fbf8f", "#fbbf24"][i % 5],
        d: 0.9 + Math.random() * 0.8,
      })),
    [],
  );
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2">
      {pieces.map((p) => (
        <motion.span
          key={p.id}
          className="absolute h-2.5 w-1.5 rounded-sm"
          style={{ background: p.c }}
          initial={{ x: 0, y: 0, opacity: 1, rotate: 0 }}
          animate={{ x: p.x, y: [0, p.y, p.y + 520], opacity: [1, 1, 0], rotate: p.r }}
          transition={{ duration: p.d * 2.2, ease: "easeOut" }}
        />
      ))}
    </div>
  );
}

interface Props {
  cards: Card[];
  title: string;
  onExit: () => void;
  onReviewed: () => void;
  onOpenPage?: (pdfId: string, page: number) => void;
  onToast: (msg: string) => void;
}

export function FlashcardDeck({ cards, title, onExit, onReviewed, onOpenPage, onToast }: Props) {
  const [queue, setQueue] = useState<Card[]>(cards);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const [tally, setTally] = useState([0, 0, 0, 0]);
  const [busy, setBusy] = useState(false);
  const total = cards.length;
  const card = queue[0];

  const rate = useCallback(
    async (r: 1 | 2 | 3 | 4) => {
      if (!card || !flipped || busy) return;
      setBusy(true);
      try {
        const next = await api.reviewCard(card.id, r);
        setTally((t) => t.map((v, i) => (i === r - 1 ? v + 1 : v)));
        setQueue((q) => {
          const rest = q.slice(1);
          // Une carte à revoir dans la séance (< 20 min) revient en fin de file.
          return next.due - Date.now() < 20 * 60_000 ? [...rest, next] : rest;
        });
        if (next.due - Date.now() >= 20 * 60_000) setDone((d) => d + 1);
        setFlipped(false);
        onReviewed();
      } catch (e) {
        onToast(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [card, flipped, busy, onReviewed, onToast],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      if (e.code === "Space") {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (["1", "2", "3", "4"].includes(e.key)) {
        rate(Number(e.key) as 1 | 2 | 3 | 4);
      } else if (e.key === "Escape") {
        onExit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rate, onExit]);

  const progress = total ? Math.min(1, done / total) : 1;

  if (!card) {
    const sum = tally.reduce((a, b) => a + b, 0);
    return (
      <div className="relative flex h-full flex-col items-center justify-center gap-6 overflow-hidden">
        <Confetti />
        <motion.div initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 200, damping: 12 }}>
          <PartyPopper size={64} className="text-claude" />
        </motion.div>
        <motion.h2 initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }} className="font-serif text-3xl">
          Séance terminée !
        </motion.h2>
        <p className="text-ink-400">
          {sum} révision{sum > 1 ? "s" : ""} · {tally[2] + tally[3]} réussie{tally[2] + tally[3] > 1 ? "s" : ""} du premier coup ou presque
        </p>
        <div className="grid grid-cols-4 gap-2 px-4 sm:flex sm:gap-3 sm:px-0">
          {RATINGS.map((r, i) => (
            <div key={r.r} className={`rounded-xl px-2 py-2 text-center ring-1 sm:px-4 ${r.cls}`}>
              <div className="text-xl font-semibold">{tally[i]}</div>
              <div className="text-[11px]">{r.label}</div>
            </div>
          ))}
        </div>
        <button onClick={onExit} className="rounded-xl bg-ink-100 px-5 py-2 text-sm font-medium text-ink-950 hover:bg-white">
          Retour
        </button>
      </div>
    );
  }

  const front = card.kind === "cloze" ? clozeMarkdown(card.front, false) : card.front;
  const back = card.kind === "cloze" ? clozeMarkdown(card.front, true) + (card.back ? `\n\n---\n\n${card.back}` : "") : card.back;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 px-3 py-2 md:px-6 md:py-3">
        <button onClick={onExit} className="touch-target rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" aria-label="Retour">
          <ArrowLeft size={17} />
        </button>
        <span className="min-w-0 max-w-[40%] truncate text-sm text-ink-300">{title}</span>
        <div className="mx-1 h-1.5 min-w-10 flex-1 md:mx-4 overflow-hidden rounded-full bg-ink-800">
          <motion.div className="h-full rounded-full bg-gradient-to-r from-claude via-fusion to-gemini" animate={{ width: `${progress * 100}%` }} transition={{ type: "spring", stiffness: 120, damping: 20 }} />
        </div>
        <span className="shrink-0 font-mono text-xs text-ink-400">
          {queue.length} restante{queue.length > 1 ? "s" : ""}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 pb-4 md:px-6 md:pb-6">
        <AnimatePresence mode="wait">
          <motion.div
            key={card.id + card.reps}
            initial={{ opacity: 0, x: 60, rotate: 2 }}
            animate={{ opacity: 1, x: 0, rotate: 0 }}
            exit={{ opacity: 0, x: -80, rotate: -3 }}
            transition={{ type: "spring", stiffness: 260, damping: 26 }}
            className="perspective w-full max-w-2xl"
          >
            <motion.div
              className="preserve-3d grid cursor-pointer"
              animate={{ rotateY: flipped ? 180 : 0 }}
              transition={{ type: "spring", stiffness: 180, damping: 22 }}
              onClick={() => setFlipped((f) => !f)}
            >
              <div className="glass backface-hidden [grid-area:1/1] flex min-h-[260px] flex-col rounded-3xl p-5 shadow-2xl md:min-h-[320px] md:p-8">
                <span className="mb-4 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                  {card.kind === "cloze" ? "Texte à trous" : "Question"}
                  {card.state === 0 && <span className="ml-2 rounded bg-claude/20 px-1.5 py-0.5 text-claude">nouvelle</span>}
                </span>
                <div className="flex flex-1 items-center">
                  <Markdown text={front} />
                </div>
                <span className="mt-4 text-center text-xs text-ink-500">
                  <span className="md:hidden">Touche la carte pour la retourner</span>
                  <span className="max-md:hidden">Espace pour retourner</span>
                </span>
              </div>
              <div className="glass backface-hidden [grid-area:1/1] flex min-h-[260px] flex-col rounded-3xl p-5 shadow-2xl md:min-h-[320px] md:p-8 [transform:rotateY(180deg)]">
                <span className="mb-4 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-saver">
                  Réponse
                  {card.page && card.pdf_id && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenPage?.(card.pdf_id!, card.page!);
                      }}
                      className="ml-auto inline-flex items-center gap-1 rounded-md bg-gemini/15 px-2 py-0.5 normal-case tracking-normal text-gemini hover:bg-gemini/25"
                    >
                      <FileText size={11} /> p. {card.page}
                    </button>
                  )}
                </span>
                <div className="flex flex-1 items-center">
                  <Markdown text={back || "_(pas de verso)_"} />
                </div>
              </div>
            </motion.div>
          </motion.div>
        </AnimatePresence>

        <div className="mt-5 min-h-16 w-full max-w-2xl md:mt-8 md:h-16 md:w-auto">
          <AnimatePresence mode="wait">
            {flipped ? (
              <motion.div key="rate" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="grid grid-cols-4 gap-2 md:flex md:gap-3">
                {RATINGS.map((r, i) => (
                  <motion.button
                    key={r.r}
                    whileHover={{ y: -3 }}
                    whileTap={{ scale: 0.94 }}
                    disabled={busy}
                    onClick={() => rate(r.r)}
                    className={`flex min-h-14 flex-col items-center justify-center rounded-2xl px-1 py-2 ring-1 transition md:w-28 md:px-3 ${r.cls}`}
                  >
                    <span className="text-sm font-semibold">{r.label}</span>
                    <span className="text-[11px] opacity-80">
                      {formatInterval(card.intervals[i])}
                      <span className="max-md:hidden"> · <kbd className="font-mono">{r.key}</kbd></span>
                    </span>
                  </motion.button>
                ))}
              </motion.div>
            ) : (
              <motion.button
                key="show"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.97 }}
                onClick={() => setFlipped(true)}
                className="inline-flex items-center gap-2 rounded-2xl bg-ink-100 px-6 py-3 text-sm font-semibold text-ink-950 max-md:min-h-14 max-md:w-full max-md:justify-center max-md:text-[15px]"
              >
                <RotateCcw size={15} /> Afficher la réponse
              </motion.button>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
