import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { listen } from "../../lib/bridge";
import {
  ArrowLeft,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  Clock,
  FileText,
  GraduationCap,
  Lightbulb,
  RotateCcw,
  Send,
  Square,
  X,
} from "lucide-react";
import { api, errorMessage } from "../../lib/api";
import { imageToData } from "../../lib/extract";
import type { ExerciseAnswer, ExerciseItem, ExerciseSet } from "../../lib/types";
import { Markdown } from "../Markdown";
import { LogoPulse } from "../Greeting";

const LEVELS: { label: string; color: string }[] = [
  { label: "Application directe", color: "#4ade80" },
  { label: "Application piégée", color: "#a3e635" },
  { label: "Raisonnement", color: "#fbbf24" },
  { label: "Cas / synthèse", color: "#fb923c" },
  { label: "Rédaction niveau examen", color: "#f87171" },
];

const KIND_LABEL: Record<string, string> = {
  cours: "Question de cours",
  application: "Application",
  calcul: "Calcul",
  interpretation: "Interprétation",
  cas: "Cas",
  redaction: "Rédaction",
};

const STAGE_LABEL: Record<string, string> = { premiere: "Première fois", revision: "Révision", finale: "Révision finale" };

const MAX_PHOTOS_PER_EXERCISE = 4;

function emptyAnswers(n: number, saved: ExerciseAnswer[] | null): ExerciseAnswer[] {
  return Array.from({ length: n }, (_, i) => ({ text: saved?.[i]?.text ?? "", images: saved?.[i]?.images ?? [] }));
}

function fmt(sec: number) {
  const s = Math.max(0, sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

interface Props {
  set: ExerciseSet;
  onExit: () => void;
  onOpenPage?: (page: number) => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
  onChanged: () => void;
}

export function ExerciseRunner({ set: initial, onExit, onOpenPage, onToast, onChanged }: Props) {
  const [set, setSet] = useState(initial);
  const exercises: ExerciseItem[] = set.data.exercises ?? [];
  const [answers, setAnswers] = useState<ExerciseAnswer[]>(() => emptyAnswers(exercises.length, initial.answers));
  const [correction, setCorrection] = useState<string>(initial.correction ?? "");
  const [correcting, setCorrecting] = useState(false);
  const [hintsShown, setHintsShown] = useState<number[]>(() => exercises.map(() => 0));
  const [confirm, setConfirm] = useState(false);
  const corrected = !!set.correction && !correcting;
  const locked = correcting || !!set.correction;
  const limit = (set.context.minutes ?? 0) * 60;
  const [elapsed, setElapsed] = useState(0);
  const dirty = useRef(false);
  const correctionRef = useRef<HTMLDivElement>(null);

  // Chrono (mode temps limité), seulement tant que la copie n'est pas rendue.
  useEffect(() => {
    if (!limit || locked) return;
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [limit, locked]);

  // Sauvegarde automatique du brouillon.
  useEffect(() => {
    if (!dirty.current || locked) return;
    const t = setTimeout(() => {
      api.saveExerciseAnswers(set.id, answers).catch(() => {});
      dirty.current = false;
    }, 900);
    return () => clearTimeout(t);
  }, [answers, set.id, locked]);

  // Correction en streaming.
  useEffect(() => {
    const subs = [
      listen<{ job_id: string; delta: string }>("claudio:gen", ({ payload }) => {
        if (payload.job_id !== set.id) return;
        setCorrection((c) => c + payload.delta);
      }),
      listen<{ job_id: string; error: string | null }>("claudio:gen-done", ({ payload }) => {
        if (payload.job_id !== set.id) return;
        setCorrecting(false);
        if (payload.error) onToast(payload.error === "Interrompu" ? "Correction interrompue." : payload.error);
        api
          .getExerciseSet(set.id)
          .then((s) => {
            if (s) {
              setSet(s);
              setCorrection(s.correction ?? "");
            }
            onChanged();
          })
          .catch((e) => onToast(errorMessage(e)));
      }),
    ];
    return () => subs.forEach((s) => s.then((un) => un()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id]);

  const update = (i: number, patch: Partial<ExerciseAnswer>) => {
    dirty.current = true;
    setAnswers((a) => a.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  };

  const addPhotos = async (i: number, files: FileList | null) => {
    if (!files) return;
    const current = answers[i]?.images.length ?? 0;
    const list = Array.from(files).slice(0, Math.max(0, MAX_PHOTOS_PER_EXERCISE - current));
    if (list.length < files.length) onToast(`${MAX_PHOTOS_PER_EXERCISE} photos au plus par exercice.`, "info");
    try {
      const imgs = await Promise.all(list.map((f) => imageToData(f)));
      dirty.current = true;
      setAnswers((a) => a.map((x, j) => (j === i ? { ...x, images: [...x.images, ...imgs] } : x)));
    } catch (e) {
      onToast(`Photo illisible : ${errorMessage(e)}`);
    }
  };

  const answered = answers.filter((a) => a.text.trim() || a.images.length).length;
  const totalPoints = exercises.reduce((s, e) => s + (e.points ?? 4), 0);

  const submit = async () => {
    setConfirm(false);
    setCorrecting(true);
    setCorrection("");
    try {
      await api.correctExercises(set.id, answers);
      requestAnimationFrame(() => correctionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      setCorrecting(false);
      onToast(errorMessage(e));
    }
  };

  const restart = async () => {
    try {
      await api.resetExerciseSet(set.id);
      setSet({ ...set, answers: null, correction: null, score: null, corrected_at: null });
      setAnswers(emptyAnswers(exercises.length, null));
      setCorrection("");
      setElapsed(0);
      setHintsShown(exercises.map(() => 0));
      onChanged();
    } catch (e) {
      onToast(errorMessage(e));
    }
  };

  const contextChips = useMemo(() => {
    const c = set.context;
    return [
      c.with_course === "avec" ? "Avec le cours" : "Sans le cours",
      c.minutes ? `${c.minutes} min` : "Temps libre",
      STAGE_LABEL[c.stage ?? "revision"] ?? "Révision",
      ...(c.goal ? [c.goal] : []),
    ];
  }, [set.context]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-white/5 px-4 py-3 sm:px-6">
        <button onClick={onExit} className="rounded-lg p-1.5 text-ink-400 hover:bg-white/5 hover:text-ink-100" title="Retour">
          <ArrowLeft size={17} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-ink-100">{set.title}</div>
          <div className="mt-0.5 flex flex-wrap gap-1.5">
            {contextChips.map((c) => (
              <span key={c} className="rounded-md bg-white/5 px-1.5 py-0.5 text-[10.5px] text-ink-400">
                {c}
              </span>
            ))}
          </div>
        </div>
        {limit > 0 && !locked && (
          <span className={`inline-flex items-center gap-1.5 font-mono text-sm ${limit - elapsed < 60 ? "text-red-300" : "text-ink-300"}`}>
            <Clock size={14} /> {limit - elapsed >= 0 ? fmt(limit - elapsed) : `+${fmt(elapsed - limit)}`}
          </span>
        )}
        {set.score != null && (
          <span className="rounded-xl bg-saver/15 px-3 py-1 text-sm font-semibold text-saver">{set.score.toLocaleString("fr-FR")} / 20</span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
          {/* Progression de difficulté */}
          <div className="flex items-center gap-1">
            {exercises.map((e, i) => {
              const lv = Math.min(5, Math.max(1, e.level || 1));
              const done = !!(answers[i]?.text.trim() || answers[i]?.images.length);
              return (
                <a
                  key={i}
                  href={`#exo-${i}`}
                  title={`Exercice ${i + 1} · niveau ${lv}`}
                  className="flex-1 rounded-full transition hover:opacity-80"
                  style={{ height: 4 + lv * 2, background: done ? LEVELS[lv - 1].color : "var(--color-ink-700)" }}
                />
              );
            })}
          </div>

          {exercises.map((ex, i) => (
            <ExerciseCard
              key={i}
              n={i}
              ex={ex}
              answer={answers[i]}
              locked={locked}
              showSolution={corrected}
              hints={hintsShown[i] ?? 0}
              onHint={() => setHintsShown((h) => h.map((x, j) => (j === i ? x + 1 : x)))}
              onText={(text) => update(i, { text })}
              onPhotos={(files) => addPhotos(i, files)}
              onRemovePhoto={(k) => update(i, { images: answers[i].images.filter((_, j) => j !== k) })}
              onOpenPage={onOpenPage}
            />
          ))}

          {!locked && (
            <div className="glass sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-2xl p-3">
              <span className="text-sm text-ink-300">
                {answered} / {exercises.length} exercices répondus · {totalPoints} points
              </span>
              <motion.button
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.97 }}
                onClick={() => (answered < exercises.length ? setConfirm(true) : submit())}
                disabled={answered === 0}
                className="ml-auto inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-claude via-fusion to-gemini px-5 py-2.5 text-sm font-semibold text-ink-950 disabled:opacity-40"
              >
                <Send size={15} /> Envoyer pour correction
              </motion.button>
            </div>
          )}

          <AnimatePresence>
            {confirm && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-2xl border border-piege/30 bg-piege/10 p-4 text-sm">
                <p className="text-ink-100">
                  {exercises.length - answered} exercice(s) sans réponse : ils compteront 0, mais tu recevras leur correction complète.
                </p>
                <div className="mt-3 flex gap-2">
                  <button onClick={submit} className="rounded-lg bg-piege px-3 py-1.5 text-sm font-medium text-ink-950">
                    Envoyer quand même
                  </button>
                  <button onClick={() => setConfirm(false)} className="rounded-lg px-3 py-1.5 text-sm text-ink-300 hover:bg-white/5">
                    Continuer à répondre
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {(correcting || correction) && (
            <motion.section
              ref={correctionRef}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              className="overflow-hidden rounded-3xl border border-fusion/30 bg-gradient-to-b from-fusion/[0.07] to-transparent"
            >
              <div className="flex items-center gap-3 border-b border-fusion/20 px-5 py-4">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-fusion/20 text-fusion">
                  {correcting ? <LogoPulse size={18} /> : <GraduationCap size={18} />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-semibold">{correcting ? "Correction en cours…" : "Correction, bilan et plan recommandé"}</div>
                  <div className="text-xs text-ink-400">Chaque exercice est noté selon son barème ; le bilan tient compte de ton contexte.</div>
                </div>
                {correcting && (
                  <button onClick={() => api.cancelExchange(set.id)} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-400 hover:bg-white/5 hover:text-ink-100">
                    <Square size={10} fill="currentColor" /> Stop
                  </button>
                )}
              </div>
              <div className="px-5 py-4">
                <Markdown text={correction || "_L'IA lit ta copie…_"} streaming={correcting} />
              </div>
            </motion.section>
          )}

          {corrected && (
            <div className="flex justify-center pb-6">
              <button onClick={restart} className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm text-ink-300 hover:bg-white/5 hover:text-ink-100">
                <RotateCcw size={14} /> Refaire la série
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ExerciseCard({
  n,
  ex,
  answer,
  locked,
  showSolution,
  hints,
  onHint,
  onText,
  onPhotos,
  onRemovePhoto,
  onOpenPage,
}: {
  n: number;
  ex: ExerciseItem;
  answer: ExerciseAnswer;
  locked: boolean;
  showSolution: boolean;
  hints: number;
  onHint: () => void;
  onText: (t: string) => void;
  onPhotos: (f: FileList | null) => void;
  onRemovePhoto: (k: number) => void;
  onOpenPage?: (page: number) => void;
}) {
  const lv = Math.min(5, Math.max(1, ex.level || 1));
  const level = LEVELS[lv - 1];
  const photoInput = useRef<HTMLInputElement>(null);
  const [solutionOpen, setSolutionOpen] = useState(false);
  const allHints = ex.hints ?? [];
  return (
    <motion.article
      id={`exo-${n}`}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: Math.min(n * 0.04, 0.3) }}
      className="glass scroll-mt-4 overflow-hidden rounded-2xl"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-white/5 px-4 py-3">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-white/5 text-xs font-bold">{n + 1}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{ex.title || `Exercice ${n + 1}`}</span>
        <span className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px]" style={{ background: `${level.color}22`, color: level.color }}>
          <span className="flex gap-0.5">
            {Array.from({ length: 5 }, (_, k) => (
              <span key={k} className="h-2 w-1 rounded-sm" style={{ background: k < lv ? level.color : `${level.color}33` }} />
            ))}
          </span>
          {level.label}
        </span>
        {ex.kind && <span className="rounded-md bg-white/5 px-2 py-0.5 text-[11px] text-ink-400">{KIND_LABEL[ex.kind] ?? ex.kind}</span>}
        <span className="text-[11px] text-ink-500">
          {ex.points ?? 4} pts{ex.suggested_minutes ? ` · ~${ex.suggested_minutes} min` : ""}
        </span>
      </div>

      <div className="space-y-3 px-4 py-4">
        <Markdown text={ex.statement} />

        {!locked && allHints.length > 0 && (
          <div className="space-y-1.5">
            {allHints.slice(0, hints).map((h, k) => (
              <motion.div key={k} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="flex gap-2 rounded-xl bg-piege/[0.07] px-3 py-2 text-[13px] text-ink-200">
                <Lightbulb size={14} className="mt-0.5 shrink-0 text-piege" /> {h}
              </motion.div>
            ))}
            {hints < allHints.length && (
              <button onClick={onHint} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-ink-400 hover:bg-white/5 hover:text-piege">
                <Lightbulb size={13} /> {hints === 0 ? "Un indice ?" : "Indice suivant"}
              </button>
            )}
          </div>
        )}

        <textarea
          value={answer.text}
          readOnly={locked}
          onChange={(e) => onText(e.target.value)}
          placeholder={locked ? "(pas de réponse écrite)" : "Ta réponse… (ou joins une photo de ta copie)"}
          rows={lv >= 4 ? 8 : 4}
          className="block w-full resize-y rounded-xl border border-white/8 bg-ink-950/50 px-3 py-2.5 text-[14px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-600 focus:border-claude/50"
        />

        <div className="flex flex-wrap items-center gap-2">
          {answer.images.map((img, k) => (
            <div key={k} className="group relative">
              <img src={`data:${img.media_type};base64,${img.data}`} alt="" className="h-16 w-16 rounded-lg object-cover ring-1 ring-white/10" />
              {!locked && (
                <button
                  onClick={() => onRemovePhoto(k)}
                  className="absolute -right-1.5 -top-1.5 hidden rounded-full bg-ink-800 p-0.5 text-ink-300 ring-1 ring-white/10 group-hover:block"
                  title="Retirer"
                >
                  <X size={11} />
                </button>
              )}
            </div>
          ))}
          {!locked && answer.images.length < MAX_PHOTOS_PER_EXERCISE && (
            <>
              <button
                onClick={() => photoInput.current?.click()}
                className="inline-flex h-16 items-center gap-2 rounded-lg border border-dashed border-white/15 px-3 text-xs text-ink-400 hover:border-claude/50 hover:text-claude"
              >
                <Camera size={15} /> Photo de ma copie
              </button>
              <input
                ref={photoInput}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                hidden
                onChange={(e) => {
                  onPhotos(e.target.files);
                  e.target.value = "";
                }}
              />
            </>
          )}
          {!!ex.pages?.length && (
            <span className="ml-auto flex gap-1">
              {ex.pages.map((p) => (
                <button key={p} onClick={() => onOpenPage?.(p)} className="inline-flex items-center gap-1 rounded-md bg-gemini/15 px-1.5 py-0.5 text-[11px] text-gemini hover:bg-gemini/25">
                  <FileText size={10} /> p. {p}
                </button>
              ))}
            </span>
          )}
        </div>

        {showSolution && (ex.solution || ex.rubric) && (
          <div className="rounded-xl border border-saver/20 bg-saver/[0.05]">
            <button onClick={() => setSolutionOpen((v) => !v)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-saver">
              <BookOpen size={13} /> Solution modèle et barème
              <ChevronDown size={13} className={`ml-auto transition ${solutionOpen ? "rotate-180" : ""}`} />
            </button>
            <AnimatePresence initial={false}>
              {solutionOpen && (
                <motion.div initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} className="overflow-hidden">
                  <div className="space-y-3 px-3 pb-3 text-[13px]">
                    {ex.solution && <Markdown text={ex.solution} />}
                    {ex.rubric && (
                      <div className="rounded-lg bg-black/20 p-2.5">
                        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
                          <Check size={12} /> Barème
                        </div>
                        <Markdown text={ex.rubric} />
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </motion.article>
  );
}
