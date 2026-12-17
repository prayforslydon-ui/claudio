import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, BookOpenCheck, Check, ChevronDown, Clock, FileText, GraduationCap, Lightbulb, Printer, Trophy, X } from "lucide-react";
import type { QuizQuestion } from "../../lib/types";
import { Markdown } from "../Markdown";

/** Barème EDN des QRM : 0 discordance = 1 point, 1 = 0,5, 2 = 0,2, au-delà = 0. */
export function ednScore(q: QuizQuestion, selected: Set<string>): number {
  const disc = q.options.filter((o) => o.correct !== selected.has(o.label)).length;
  return disc === 0 ? 1 : disc === 1 ? 0.5 : disc === 2 ? 0.2 : 0;
}

function fmtTime(s: number) {
  const m = Math.floor(Math.abs(s) / 60);
  const r = Math.abs(s) % 60;
  return `${s < 0 ? "-" : ""}${m}:${String(r).padStart(2, "0")}`;
}

interface Item {
  question: QuizQuestion;
  /** Index dans le quiz d'origine (pour l'historique). */
  index: number;
  quizId: string;
}

interface Props {
  title: string;
  intro?: string;
  kind: "qcm" | "cas";
  items: Item[];
  chrono: boolean;
  /** Mode partiel : aucune correction pendant l'épreuve, tout est corrigé à la fin. */
  exam?: boolean;
  onAnswer: (quizId: string, index: number, answer: string[], score: number) => void;
  onExit: () => void;
  onOpenPage?: (page: number) => void;
}

export function QuizRunner({ title, intro, kind, items, chrono, exam = false, onAnswer, onExit, onOpenPage }: Props) {
  const [idx, setIdx] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [validated, setValidated] = useState(false);
  const [scores, setScores] = useState<number[]>([]);
  const [answers, setAnswers] = useState<string[][]>([]);
  const [elapsed, setElapsed] = useState(0);
  const finished = idx >= items.length;
  const item = items[Math.min(idx, items.length - 1)];
  const budget = items.length * (kind === "cas" ? 120 : 90);

  useEffect(() => {
    if (!chrono || finished) return;
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [chrono, finished]);

  const validate = useCallback(() => {
    if (validated || finished) return;
    const s = ednScore(item.question, selected);
    const answer = [...selected].sort();
    setScores((x) => [...x, s]);
    setAnswers((x) => [...x, answer]);
    onAnswer(item.quizId, item.index, answer, s);
    if (exam) {
      // Mode partiel : on enchaîne sans montrer la correction.
      setIdx((i) => i + 1);
      setSelected(new Set());
    } else {
      setValidated(true);
    }
  }, [validated, finished, item, selected, onAnswer, exam]);

  const next = useCallback(() => {
    setIdx((i) => i + 1);
    setSelected(new Set());
    setValidated(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (finished) return;
      const k = e.key.toUpperCase();
      if (!validated && ["A", "B", "C", "D", "E"].includes(k)) {
        setSelected((s) => {
          const n = new Set(s);
          n.has(k) ? n.delete(k) : n.add(k);
          return n;
        });
      } else if (e.key === "Enter") {
        validated ? next() : validate();
      } else if (e.key === "Escape") onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [validated, finished, validate, next, onExit]);

  // Dossier progressif : énoncé de départ + informations révélées jusqu'ici.
  const history = useMemo(
    () => (kind === "cas" ? items.slice(0, Math.min(idx, items.length - 1) + 1).map((it) => it.question.context).filter(Boolean) as string[] : []),
    [kind, items, idx],
  );

  if (finished) {
    const total = scores.reduce((a, b) => a + b, 0);
    const pct = items.length ? total / items.length : 0;
    const R = 54;
    const C = 2 * Math.PI * R;
    return (
      <div className="h-full min-h-0 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col items-center gap-5 px-6 py-10">
          <motion.div initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="relative h-40 w-40">
            <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90">
              <circle cx="64" cy="64" r={R} fill="none" stroke="var(--color-ink-800)" strokeWidth="10" />
              <motion.circle
                cx="64"
                cy="64"
                r={R}
                fill="none"
                stroke={pct >= 0.7 ? "var(--color-saver)" : pct >= 0.5 ? "var(--color-piege)" : "var(--color-alerte)"}
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={C}
                initial={{ strokeDashoffset: C }}
                animate={{ strokeDashoffset: C * (1 - pct) }}
                transition={{ duration: 1.2, ease: "easeOut" }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <Trophy size={20} className="text-piege" />
              <span className="text-3xl font-semibold">{Math.round(pct * 100)}%</span>
            </div>
          </motion.div>
          <h2 className="font-serif text-2xl">
            {total.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} / {items.length} points
            <span className="ml-2 text-base text-ink-400">· {((pct * 20) || 0).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} / 20</span>
          </h2>
          {chrono && <p className="text-sm text-ink-400">Temps : {fmtTime(elapsed)}</p>}
          <div className="flex max-w-xl flex-wrap justify-center gap-2">
            {scores.map((s, i) => (
              <a
                key={i}
                href={`#corr-${i}`}
                className={`rounded-lg px-2.5 py-1 text-xs ${s === 1 ? "bg-saver/15 text-saver" : s > 0 ? "bg-piege/15 text-piege" : "bg-red-500/15 text-red-300"}`}
              >
                Q{i + 1} · {s.toLocaleString("fr-FR")}
              </a>
            ))}
          </div>
          <p className="text-xs text-ink-500">Les questions imparfaites sont ajoutées à « À revoir ».</p>
          <div className="flex gap-2">
            <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm text-ink-300 hover:bg-white/5">
              <Printer size={15} /> Imprimer le corrigé
            </button>
            <button onClick={onExit} className="rounded-xl bg-ink-100 px-5 py-2 text-sm font-medium text-ink-950 hover:bg-white">
              Terminer
            </button>
          </div>

          <CorrectionReport title={title} intro={intro} kind={kind} items={items} answers={answers} scores={scores} onOpenPage={onOpenPage} />
        </div>
      </div>
    );
  }

  const q = item.question;
  const remaining = budget - elapsed;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-white/5 px-3 py-2 md:px-6 md:py-3">
        <button onClick={onExit} className="touch-target rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" aria-label="Retour">
          <ArrowLeft size={17} />
        </button>
        <span className="min-w-0 truncate text-sm text-ink-300">{title}</span>
        {/* Téléphone : compteur « 3/12 » au lieu d'une pastille par question (qui débordait). */}
        <span className="ml-auto shrink-0 font-mono text-xs text-ink-400 md:hidden">
          {idx + 1}/{items.length}
        </span>
        <div className="ml-auto flex items-center gap-1 max-md:hidden">
          {items.map((_, i) => (
            <span
              key={i}
              className={`h-1.5 w-5 rounded-full transition ${
                i < scores.length ? (scores[i] === 1 ? "bg-saver" : scores[i] > 0 ? "bg-piege" : "bg-red-400") : i === idx ? "bg-ink-300" : "bg-ink-700"
              }`}
            />
          ))}
        </div>
        {chrono && (
          <span className={`inline-flex shrink-0 items-center gap-1.5 font-mono text-xs md:ml-3 ${remaining < 0 ? "text-red-300" : "text-ink-400"}`}>
            <Clock size={13} /> {fmtTime(remaining)}
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <AnimatePresence mode="wait">
          <motion.div
            key={idx}
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -40 }}
            transition={{ type: "spring", stiffness: 260, damping: 28 }}
            className="mx-auto max-w-3xl px-4 py-5 md:px-6 md:py-8"
          >
            {kind === "cas" && (intro || history.length > 0) && (
              <div className="glass mb-6 rounded-2xl p-5">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-alerte">Dossier clinique</div>
                {intro && <Markdown text={intro} />}
                {history.map((h, i) => (
                  <motion.div
                    key={i}
                    initial={i === history.length - 1 ? { opacity: 0, height: 0 } : false}
                    animate={{ opacity: i === history.length - 1 ? 1 : 0.65, height: "auto" }}
                    className={`mt-3 border-l-2 pl-3 ${i === history.length - 1 ? "border-claude" : "border-ink-700"}`}
                  >
                    <Markdown text={h} />
                  </motion.div>
                ))}
              </div>
            )}

            <div className="mb-1 text-xs font-semibold text-ink-500">
              Question {idx + 1} / {items.length} · plusieurs réponses possibles{exam ? " · mode partiel : correction à la fin" : ""}
            </div>
            <div className="mb-5">
              <Markdown text={q.stem} />
            </div>

            <div className="space-y-2.5">
              {q.options.map((o) => {
                const isSel = selected.has(o.label);
                const status = !validated ? null : o.correct === isSel ? "ok" : "ko";
                return (
                  <motion.div key={o.label} layout>
                    <button
                      disabled={validated}
                      onClick={() =>
                        setSelected((s) => {
                          const n = new Set(s);
                          n.has(o.label) ? n.delete(o.label) : n.add(o.label);
                          return n;
                        })
                      }
                      className={`flex w-full items-start gap-3 rounded-2xl border p-4 text-left transition ${
                        status === "ko" ? "animate-shake" : status === "ok" && isSel ? "animate-tada" : ""
                      } ${
                        status === "ok"
                          ? "border-saver/50 bg-saver/10"
                          : status === "ko"
                            ? "border-red-400/50 bg-red-500/10"
                            : isSel
                              ? "border-claude/60 bg-claude/10"
                              : "border-white/8 bg-white/[0.02] hover:border-white/20"
                      }`}
                    >
                      <span
                        className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg text-sm font-bold ${
                          isSel ? "bg-claude text-ink-950" : "bg-ink-800 text-ink-300"
                        }`}
                      >
                        {o.label}
                      </span>
                      <span className="flex-1 pt-0.5 text-[15px] text-ink-100">{o.text}</span>
                      {validated && (
                        <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className={o.correct ? "text-saver" : "text-red-300"}>
                          {o.correct ? <Check size={18} /> : <X size={18} />}
                        </motion.span>
                      )}
                    </button>
                    <AnimatePresence>
                      {validated && o.explanation && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          className="mx-4 mt-1.5 flex items-start gap-2 overflow-hidden text-[13px] text-ink-400"
                        >
                          <span className={`font-semibold ${o.correct ? "text-saver" : "text-red-300"}`}>{o.correct ? "Vrai" : "Faux"} —</span>
                          <span className="flex-1">{o.explanation}</span>
                          {o.page && (
                            <button onClick={() => onOpenPage?.(o.page!)} className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gemini/15 px-1.5 py-0.5 text-[11px] text-gemini hover:bg-gemini/25">
                              <FileText size={10} /> p. {o.page}
                            </button>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                );
              })}
            </div>

            <AnimatePresence>
              {validated && (
                <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="glass mt-6 rounded-2xl p-4">
                  <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
                    Score :{" "}
                    <span className={scores[idx] === 1 ? "text-saver" : scores[idx] > 0 ? "text-piege" : "text-red-300"}>
                      {scores[idx]?.toLocaleString("fr-FR")} / 1
                    </span>
                  </div>
                  {q.explanation && <Markdown text={q.explanation} />}
                </motion.div>
              )}
            </AnimatePresence>

            <div className="mt-6 flex justify-end max-md:[&>button]:min-h-12 max-md:[&>button]:w-full max-md:[&>button]:justify-center">
              {validated ? (
                <motion.button whileTap={{ scale: 0.96 }} onClick={next} className="inline-flex items-center gap-2 rounded-xl bg-ink-100 px-5 py-2.5 text-sm font-semibold text-ink-950">
                  {idx + 1 < items.length ? "Question suivante" : "Voir le résultat"} <ArrowRight size={15} />
                </motion.button>
              ) : (
                <motion.button
                  whileTap={{ scale: 0.96 }}
                  onClick={validate}
                  disabled={selected.size === 0 && !exam}
                  className="rounded-xl bg-claude px-5 py-2.5 text-sm font-semibold text-ink-950 disabled:opacity-40"
                >
                  {exam ? (selected.size === 0 ? "Passer (Entrée)" : idx + 1 < items.length ? "Valider et continuer (Entrée)" : "Rendre la copie (Entrée)") : "Valider (Entrée)"}
                </motion.button>
              )}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

/**
 * Encadré « Corrigé complet » affiché à la fin du QCM : pour chaque question, la réponse de
 * l'étudiant, les bonnes réponses, l'explication de chaque erreur et la référence au cours.
 */
function CorrectionReport({
  title,
  intro,
  kind,
  items,
  answers,
  scores,
  onOpenPage,
}: {
  title: string;
  intro?: string;
  kind: "qcm" | "cas";
  items: Item[];
  answers: string[][];
  scores: number[];
  onOpenPage?: (page: number) => void;
}) {
  const [onlyMistakes, setOnlyMistakes] = useState(false);
  const mistakes = scores.filter((s) => s < 1).length;
  return (
    <motion.section
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.5 }}
      className="print-target mt-4 w-full overflow-hidden rounded-2xl border border-fusion/30 bg-gradient-to-b from-fusion/[0.07] to-transparent"
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-fusion/20 px-5 py-4">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-fusion/20 text-fusion">
          <GraduationCap size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink-100">Corrigé complet</div>
          <div className="truncate text-xs text-ink-400">
            {title} · {items.length} questions · {mistakes === 0 ? "aucune erreur" : `${mistakes} à retravailler`}
          </div>
        </div>
        {mistakes > 0 && mistakes < items.length && (
          <button
            onClick={() => setOnlyMistakes((v) => !v)}
            className={`rounded-lg px-3 py-1.5 text-xs ${onlyMistakes ? "bg-fusion/20 text-fusion" : "text-ink-400 hover:bg-white/5 hover:text-ink-200"}`}
          >
            {onlyMistakes ? "Tout afficher" : "Mes erreurs seulement"}
          </button>
        )}
      </div>

      {kind === "cas" && intro && (
        <div className="border-b border-white/5 px-5 py-4 text-sm">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-alerte">Énoncé du dossier</div>
          <Markdown text={intro} />
        </div>
      )}

      <ol className="divide-y divide-white/5">
        {items.map((it, i) => {
          const score = scores[i] ?? 0;
          if (onlyMistakes && score === 1) return null;
          return <CorrectionItem key={i} n={i} item={it} answer={answers[i] ?? []} score={score} kind={kind} onOpenPage={onOpenPage} />;
        })}
      </ol>
    </motion.section>
  );
}

function CorrectionItem({
  n,
  item,
  answer,
  score,
  kind,
  onOpenPage,
}: {
  n: number;
  item: Item;
  answer: string[];
  score: number;
  kind: "qcm" | "cas";
  onOpenPage?: (page: number) => void;
}) {
  const q = item.question;
  const [open, setOpen] = useState(score < 1);
  const chosen = new Set(answer);
  const correct = q.options.filter((o) => o.correct).map((o) => o.label);
  const tone = score === 1 ? "text-saver" : score > 0 ? "text-piege" : "text-red-300";
  return (
    <li id={`corr-${n}`} className="px-5 py-4">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-start gap-3 text-left">
        <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg text-xs font-bold ${score === 1 ? "bg-saver/15" : score > 0 ? "bg-piege/15" : "bg-red-500/15"} ${tone}`}>
          {n + 1}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm text-ink-100">{q.stem.replace(/[*_#`]/g, "")}</span>
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
            <span className="text-ink-400">
              Ta réponse : <b className="text-ink-200">{answer.length ? answer.join(", ") : "aucune"}</b>
            </span>
            <span className="text-ink-400">
              Attendu : <b className="text-saver">{correct.join(", ") || "—"}</b>
            </span>
            <span className={tone}>{score.toLocaleString("fr-FR")} / 1</span>
          </span>
        </span>
        <ChevronDown size={16} className={`mt-1 shrink-0 text-ink-500 transition ${open ? "rotate-180" : ""}`} />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mt-3 space-y-3 pl-10">
              {kind === "cas" && q.context && (
                <div className="border-l-2 border-ink-700 pl-3 text-sm text-ink-300">
                  <Markdown text={q.context} />
                </div>
              )}
              <div className="text-sm">
                <Markdown text={q.stem} />
              </div>
              <ul className="space-y-1.5">
                {q.options.map((o) => {
                  const picked = chosen.has(o.label);
                  const right = o.correct === picked;
                  return (
                    <li
                      key={o.label}
                      className={`rounded-xl border px-3 py-2 text-[13px] ${
                        o.correct ? "border-saver/30 bg-saver/[0.06]" : picked ? "border-red-400/30 bg-red-500/[0.06]" : "border-white/5"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <span className={`font-bold ${o.correct ? "text-saver" : "text-ink-400"}`}>{o.label}.</span>
                        <span className="flex-1 text-ink-100">{o.text}</span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[11px]">
                          {picked && <span className={`rounded px-1.5 py-0.5 ${right ? "bg-saver/15 text-saver" : "bg-red-500/15 text-red-300"}`}>cochée</span>}
                          {o.correct ? <Check size={14} className="text-saver" /> : <X size={14} className="text-ink-500" />}
                        </span>
                      </div>
                      {o.explanation && (
                        <div className="mt-1 flex items-start gap-2 pl-5 text-ink-400">
                          <span className="flex-1">
                            {!right && <b className="text-red-300">{picked ? "Erreur : " : "Oubli : "}</b>}
                            {o.explanation}
                          </span>
                          {o.page ? (
                            <button
                              onClick={() => onOpenPage?.(o.page!)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-gemini/15 px-1.5 py-0.5 text-[11px] text-gemini hover:bg-gemini/25"
                            >
                              <FileText size={10} /> p. {o.page}
                            </button>
                          ) : null}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {q.explanation && (
                <div className="flex gap-2 rounded-xl bg-white/[0.03] p-3 text-[13px] text-ink-300">
                  <BookOpenCheck size={15} className="mt-0.5 shrink-0 text-gemini" />
                  <div className="min-w-0 flex-1">
                    <Markdown text={q.explanation} />
                  </div>
                </div>
              )}
              {q.key_point && (
                <div className="flex gap-2 rounded-xl border border-piege/25 bg-piege/[0.06] p-3 text-[13px]">
                  <Lightbulb size={15} className="mt-0.5 shrink-0 text-piege" />
                  <div className="min-w-0 flex-1">
                    <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-wider text-piege">À retenir</div>
                    <Markdown text={q.key_point} />
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}
