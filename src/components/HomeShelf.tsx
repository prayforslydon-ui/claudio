/**
 * Sous la barre de saisie d'une nouvelle conversation : des points de départ concrets
 * (idées de questions, ce qui t'attend aujourd'hui, tes derniers polycopiés).
 */
import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { CalendarClock, GraduationCap, Layers, Lightbulb, ListTree, PenLine, Timer } from "lucide-react";
import type { PdfDoc } from "../lib/types";
import type { GreetingContext } from "./Greeting";
import { PdfCover } from "./PdfCover";

const IDEAS = [
  { icon: GraduationCap, label: "Interroge-moi", text: "Pose-moi 5 questions pour vérifier que j'ai compris : " },
  { icon: Lightbulb, label: "Explique simplement", text: "Explique-moi simplement, avec un exemple : " },
  { icon: ListTree, label: "Résume un cours", text: "Résume en 10 points clés, avec les définitions à connaître : " },
  { icon: PenLine, label: "Corrige mon raisonnement", text: "Voici mon raisonnement, trouve les erreurs et explique-les : " },
];

interface Props {
  context?: Promise<GreetingContext>;
  pdfs: PdfDoc[];
  /** Cartes dues maintenant (à jour, contrairement au contexte de salutation). */
  dueCount: number;
  onAsk: (text: string) => void;
  onOpenPdf: (id: string) => void;
  onReview: () => void;
  onPlanning: () => void;
}

const rise = (i: number) => ({ initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.15 + i * 0.05, duration: 0.35, ease: [0.22, 1, 0.36, 1] as const } });

export function HomeShelf(p: Props) {
  const [ctx, setCtx] = useState<GreetingContext | null>(null);
  useEffect(() => {
    let alive = true;
    p.context?.then((c) => alive && setCtx(c)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [p.context]);

  const recent = [...p.pdfs].sort((a, b) => b.created_at - a.created_at).slice(0, 4);
  const today: { key: string; icon: typeof Timer; tint: string; title: string; sub: string; onClick: () => void }[] = [];
  if (ctx?.session)
    today.push({
      key: "session",
      icon: Timer,
      tint: "bg-claude/12 text-claude",
      title: ctx.session.title,
      sub: ctx.session.start ? `Séance prévue à ${ctx.session.start.replace(":", "h")}` : "Séance prévue aujourd'hui",
      onClick: p.onPlanning,
    });
  if (p.dueCount > 0)
    today.push({
      key: "due",
      icon: Layers,
      tint: "bg-gemini/12 text-gemini",
      title: `${p.dueCount} carte${p.dueCount > 1 ? "s" : ""} à réviser`,
      sub: "Quelques minutes suffisent",
      onClick: p.onReview,
    });
  if (ctx?.exam)
    today.push({
      key: "exam",
      icon: CalendarClock,
      tint: "bg-piege/12 text-piege",
      title: ctx.exam.title,
      sub: ctx.exam.days === 0 ? "Examen aujourd'hui" : ctx.exam.days === 1 ? "Examen demain" : `Examen dans ${ctx.exam.days} jours`,
      onClick: p.onPlanning,
    });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4">
      <div className="flex flex-wrap justify-center gap-2">
        {IDEAS.map(({ icon: Icon, label, text }, i) => (
          <motion.button
            key={label}
            {...rise(i)}
            onClick={() => p.onAsk(text)}
            className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-1.5 text-[13px] text-ink-300 transition hover:border-white/15 hover:bg-white/[0.04] hover:text-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude"
          >
            <Icon size={14} className="text-ink-400" /> {label}
          </motion.button>
        ))}
      </div>

      {today.length > 0 && (
        <motion.section {...rise(4)} aria-label="Aujourd'hui">
          <h3 className="mb-2 px-1 text-xs font-medium text-ink-500">Aujourd'hui</h3>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {today.map(({ key, icon: Icon, tint, title, sub, onClick }) => (
              <button
                key={key}
                onClick={onClick}
                className="glass flex items-center gap-3 rounded-xl px-3.5 py-3 text-left transition hover:border-white/20 hover:bg-ink-750 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude"
              >
                <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${tint}`}>
                  <Icon size={17} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-ink-100">{title}</span>
                  <span className="block truncate text-xs text-ink-500">{sub}</span>
                </span>
              </button>
            ))}
          </div>
        </motion.section>
      )}

      {recent.length > 0 && (
        <motion.section {...rise(5)} aria-label="Tes polycopiés">
          <h3 className="mb-2 px-1 text-xs font-medium text-ink-500">Pose une question sur un polycopié</h3>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {recent.map((d) => (
              <button
                key={d.id}
                onClick={() => p.onOpenPdf(d.id)}
                title={d.title}
                className="glass group flex flex-col overflow-hidden rounded-xl text-left transition hover:border-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude"
              >
                <span className="block h-28 overflow-hidden border-b border-white/[0.06] bg-ink-850 pt-3">
                  <PdfCover id={d.id} size={d.size} pages={d.pages} />
                </span>
                <span className="block px-3 py-2.5">
                  <span className="line-clamp-1 text-[13px] font-medium text-ink-100">{d.title}</span>
                  <span className="block text-[11px] text-ink-500">{d.pages ? `${d.pages} pages` : "PDF"}</span>
                </span>
              </button>
            ))}
          </div>
        </motion.section>
      )}
    </div>
  );
}
