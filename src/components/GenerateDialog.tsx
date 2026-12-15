import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BookMarked, Brain, ClipboardList, Layers3, ListChecks, Loader2, NotebookPen, ScrollText, Sparkles, Stethoscope, X } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import type { Card, ExerciseContext, ExerciseSet, GenSource, Note, PdfDoc, Quiz } from "../lib/types";
import { uuid } from "../lib/format";
import { TrustTicker } from "./Greeting";

type Kind = "synthese" | "complet" | "pieges" | "cards" | "qcm" | "cas" | "exercices";

const OPTIONS: { id: Kind; label: string; desc: string; icon: typeof Layers3; color: string }[] = [
  { id: "synthese", label: "Fiche synthétique", desc: "L'essentiel en 1 à 2 pages, tableaux et arbre décisionnel.", icon: BookMarked, color: "var(--color-fusion)" },
  { id: "complet", label: "Cours complet structuré", desc: "Plan détaillé, toutes les notions, sans remplissage.", icon: ScrollText, color: "var(--color-gemini)" },
  { id: "pieges", label: "Fiche réflexe / pièges", desc: "Chiffres, réflexes et formulations-pièges des QCM.", icon: ListChecks, color: "var(--color-piege)" },
  { id: "cards", label: "Flashcards", desc: "Questions/réponses et textes à trous, planifiés en FSRS.", icon: Layers3, color: "var(--color-claude)" },
  { id: "qcm", label: "Série de QRM", desc: "5 propositions A à E, correction proposition par proposition.", icon: ClipboardList, color: "var(--color-traitement)" },
  { id: "cas", label: "Dossier clinique progressif", desc: "Un patient, des questions qui font avancer le cas.", icon: Stethoscope, color: "var(--color-alerte)" },
  {
    id: "exercices",
    label: "Exercices interactifs",
    desc: "Du plus simple à la rédaction niveau examen ; réponses en texte ou en photo, correction complète et bilan.",
    icon: NotebookPen,
    color: "var(--color-physio)",
  },
];

/** Petit groupe de choix (diagnostic de contexte avant les exercices). */
function Chips<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div>
      <div className="mb-1.5 text-xs text-ink-300">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([v, l]) => (
          <button
            key={String(v)}
            onClick={() => onChange(v)}
            className={`rounded-lg border px-2.5 py-1 text-xs transition ${value === v ? "border-physio/60 bg-physio/15 text-ink-100" : "border-white/10 text-ink-400 hover:text-ink-200"}`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

const LOADING: Record<Kind, string[]> = {
  synthese: [],
  complet: [],
  pieges: [],
  cards: ["Repérage des notions tombables…", "Rédaction des cartes…", "Ajout des numéros de page…"],
  qcm: ["Lecture du polycopié…", "Écriture des propositions A à E…", "Rédaction des corrections…"],
  cas: ["Création du patient…", "Construction du dossier progressif…", "Rédaction des corrections…"],
  exercices: ["Repérage des notions du chapitre…", "Montée en difficulté jusqu'au niveau examen…", "Rédaction des solutions et des barèmes…"],
};

export type GenerateTarget = { pdf?: PdfDoc; note?: Note; pageFrom?: number; pageTo?: number };

interface Props {
  target: GenerateTarget;
  onClose: () => void;
  onNoteStarted: (noteId: string, pdfId: string | null) => void;
  onCardsCreated: (cards: Card[]) => void;
  onQuizCreated: (quiz: Quiz) => void;
  onExercisesCreated: (set: ExerciseSet) => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
}

export function GenerateDialog({ target, onClose, onNoteStarted, onCardsCreated, onQuizCreated, onExercisesCreated, onToast }: Props) {
  const [kind, setKind] = useState<Kind>(target.note ? "cards" : "synthese");
  const [from, setFrom] = useState<string>(target.pageFrom ? String(target.pageFrom) : "");
  const [to, setTo] = useState<string>(target.pageTo ? String(target.pageTo) : "");
  const [count, setCount] = useState(20);
  const [heavy, setHeavy] = useState(false);
  const [ctx, setCtx] = useState<ExerciseContext>({ with_course: "sans", minutes: 0, stage: "revision", goal: "" });
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const sourceTitle = target.pdf?.title ?? target.note?.title ?? "";
  const isNote = kind === "synthese" || kind === "complet" || kind === "pieges";
  const pages = target.pdf?.pages ?? 0;
  const whole = !from && !to;

  useEffect(() => {
    setCount(kind === "cards" ? 20 : kind === "qcm" ? 10 : kind === "exercices" ? 8 : 6);
  }, [kind]);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setStep((s) => s + 1), 2800);
    return () => clearInterval(t);
  }, [busy]);

  const source = (): GenSource => ({
    pdf_id: target.pdf?.id ?? null,
    note_id: target.note?.id ?? null,
    page_from: from ? Number(from) : null,
    page_to: to ? Number(to) : null,
    heavy,
  });

  const run = async () => {
    setBusy(true);
    try {
      if (isNote) {
        const id = uuid();
        const range = whole ? "" : ` (p. ${from || 1}–${to || pages})`;
        const label = { synthese: "Fiche", complet: "Cours", pieges: "Réflexes & pièges" }[kind as "synthese"];
        await api.generateNote(id, source(), kind, `${label} — ${sourceTitle}${range}`);
        onNoteStarted(id, target.pdf?.id ?? target.note?.pdf_id ?? null);
        onClose();
      } else if (kind === "cards") {
        const cards = await api.generateFlashcards(source(), count);
        onCardsCreated(cards);
        onClose();
      } else if (kind === "exercices") {
        const set = await api.generateExercises(source(), count, { ...ctx, goal: ctx.goal?.trim() || null });
        onExercisesCreated(set);
        onClose();
      } else {
        const quiz = await api.generateQuiz(source(), kind, count);
        onQuizCreated(quiz);
        onClose();
      }
    } catch (e) {
      onToast(errorMessage(e));
      setBusy(false);
    }
  };

  const loadingLines = LOADING[kind];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-6 backdrop-blur-sm"
      onMouseDown={(e) => !busy && e.target === e.currentTarget && onClose()}
    >
      <motion.div
        initial={{ scale: 0.94, y: 16, opacity: 0 }}
        animate={{ scale: 1, y: 0, opacity: 1 }}
        exit={{ scale: 0.96, opacity: 0 }}
        transition={{ type: "spring", stiffness: 300, damping: 26 }}
        className="glass w-full max-w-2xl overflow-hidden rounded-3xl shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-white/5 px-6 py-4">
          <Sparkles size={18} className="text-fusion" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold">Générer depuis le cours</h2>
            <p className="truncate text-xs text-ink-400">{sourceTitle}</p>
          </div>
          {!busy && (
            <button onClick={onClose} className="ml-auto rounded-md p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100">
              <X size={17} />
            </button>
          )}
        </div>

        <AnimatePresence mode="wait">
          {busy && !isNote ? (
            <motion.div key="busy" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex flex-col items-center gap-5 px-6 py-14">
              <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2.4, ease: "linear" }} className="relative h-16 w-16">
                <span className="absolute inset-0 rounded-full border-2 border-transparent border-t-claude border-r-fusion" />
                <span className="absolute inset-2 rounded-full border-2 border-transparent border-b-gemini border-l-fusion" />
              </motion.div>
              <AnimatePresence mode="wait">
                <motion.p key={step % loadingLines.length} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} className="text-sm text-ink-200">
                  {loadingLines[step % loadingLines.length]}
                </motion.p>
              </AnimatePresence>
              <TrustTicker className="w-full" />
            </motion.div>
          ) : (
            <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-5 px-6 py-5">
              <div className="grid grid-cols-2 gap-2">
                {OPTIONS.map((o, i) => (
                  <motion.button
                    key={o.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: i * 0.03 }}
                    whileHover={{ y: -2 }}
                    onClick={() => setKind(o.id)}
                    className={`flex items-start gap-3 rounded-2xl border p-3 text-left transition ${kind === o.id ? "border-white/25 bg-white/[0.06]" : "border-white/5 hover:border-white/15"}`}
                  >
                    <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in srgb, ${o.color} 16%, transparent)`, color: o.color }}>
                      <o.icon size={16} />
                    </span>
                    <span>
                      <span className="block text-sm font-medium text-ink-100">{o.label}</span>
                      <span className="text-[11.5px] leading-snug text-ink-400">{o.desc}</span>
                    </span>
                  </motion.button>
                ))}
              </div>

              {kind === "exercices" && (
                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="space-y-3 rounded-2xl border border-physio/20 bg-physio/[0.05] p-4">
                  <p className="text-xs font-medium text-physio">Trois questions rapides pour adapter la série, la correction et le bilan :</p>
                  <Chips
                    label="Comment vas-tu travailler ?"
                    value={ctx.with_course}
                    options={[
                      ["sans", "Sans le cours"],
                      ["avec", "Avec le cours"],
                    ]}
                    onChange={(v) => setCtx({ ...ctx, with_course: v })}
                  />
                  <Chips
                    label="Temps disponible"
                    value={ctx.minutes ?? 0}
                    options={[
                      [0, "Libre"],
                      [20, "20 min"],
                      [45, "45 min"],
                      [60, "1 h"],
                      [120, "2 h (type partiel)"],
                    ]}
                    onChange={(v) => setCtx({ ...ctx, minutes: v })}
                  />
                  <Chips
                    label="Où en es-tu sur ce chapitre ?"
                    value={ctx.stage}
                    options={[
                      ["premiere", "Première fois"],
                      ["revision", "En révision"],
                      ["finale", "Révision finale"],
                    ]}
                    onChange={(v) => setCtx({ ...ctx, stage: v })}
                  />
                  <input
                    value={ctx.goal ?? ""}
                    onChange={(e) => setCtx({ ...ctx, goal: e.target.value })}
                    placeholder="Objectif ou échéance (facultatif) — ex. « partiel dans 10 jours »"
                    className="w-full rounded-lg bg-ink-900 px-3 py-1.5 text-sm outline-none ring-1 ring-ink-700 placeholder:text-ink-600"
                  />
                </motion.div>
              )}

              <div className="flex flex-wrap items-end gap-4">
                {target.pdf && (
                  <label className="text-xs text-ink-300">
                    Pages (vide = tout le poly)
                    <span className="mt-1.5 flex items-center gap-2">
                      <input value={from} onChange={(e) => setFrom(e.target.value.replace(/\D/g, ""))} placeholder="1" className="w-16 rounded-lg bg-ink-900 px-2 py-1.5 text-center text-sm outline-none ring-1 ring-ink-700" />
                      à
                      <input value={to} onChange={(e) => setTo(e.target.value.replace(/\D/g, ""))} placeholder={String(pages || "fin")} className="w-16 rounded-lg bg-ink-900 px-2 py-1.5 text-center text-sm outline-none ring-1 ring-ink-700" />
                    </span>
                  </label>
                )}
                {!isNote && (
                  <label className="text-xs text-ink-300">
                    Nombre
                    <input type="number" min={1} max={kind === "exercices" ? 20 : 80} value={count} onChange={(e) => setCount(Number(e.target.value))} className="mt-1.5 block w-20 rounded-lg bg-ink-900 px-2 py-1.5 text-sm outline-none ring-1 ring-ink-700" />
                  </label>
                )}
                <button
                  onClick={() => setHeavy((h) => !h)}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition ${heavy ? "border-claude/60 bg-claude/15 text-claude" : "border-white/10 text-ink-400 hover:text-ink-200"}`}
                  title="Utilise Claude Opus (raisonnement lourd) : plus lent, plus fin"
                >
                  <Brain size={14} /> Raisonnement lourd
                </button>
              </div>

              {target.pdf && whole && pages > 50 && (
                <p className="rounded-xl bg-gemini/10 px-3 py-2 text-xs text-gemini">
                  Poly de {pages} pages en entier : la génération passe par Gemini et sa grande fenêtre de contexte.
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button onClick={onClose} className="rounded-xl px-4 py-2 text-sm text-ink-300 hover:bg-white/5">
                  Annuler
                </button>
                <motion.button
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.97 }}
                  onClick={run}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-claude via-fusion to-gemini px-5 py-2 text-sm font-semibold text-ink-950 shadow-lg disabled:opacity-60"
                >
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} Générer
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </motion.div>
  );
}
