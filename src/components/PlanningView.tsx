import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  BookOpen,
  CalendarClock,
  CalendarPlus,
  Check,
  ClipboardList,
  Flame,
  Layers3,
  NotebookPen,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ScrollText,
  SkipForward,
  Sparkles,
  Square,
  Timer,
  Trash2,
  X,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { addDays, localDay } from "../lib/notify";
import type { Exam, Folder, PlanSession, SessionKind } from "../lib/types";
import { fmtClock, PHASE_COLOR, PHASE_LABEL, usePomodoro } from "../hooks/usePomodoro";
import { LogoPulse } from "./Greeting";
import { Markdown } from "./Markdown";

const KIND: Record<SessionKind, { label: string; color: string; icon: typeof BookOpen }> = {
  cours: { label: "Cours", color: "#6a9bf4", icon: BookOpen },
  fiche: { label: "Fiche", color: "#b08cf5", icon: ScrollText },
  flashcards: { label: "Flashcards", color: "#d97757", icon: Layers3 },
  qcm: { label: "QCM", color: "#4ade80", icon: ClipboardList },
  exercices: { label: "Exercices", color: "#c084fc", icon: NotebookPen },
  annales: { label: "Annales", color: "#f87171", icon: Timer },
  revision: { label: "Révision", color: "#fbbf24", icon: RotateCcw },
};

const DAYS_SHORT = ["L", "M", "M", "J", "V", "S", "D"];

function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split("-").map(Number);
  const [y2, m2, d2] = b.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

function dayTitle(day: string, today: string): string {
  const diff = daysBetween(today, day);
  if (diff === 0) return "Aujourd'hui";
  if (diff === 1) return "Demain";
  return toDate(day).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}

function toDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function minutesLabel(m: number) {
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? String(m % 60).padStart(2, "0") : ""}` : `${m} min`;
}

interface Props {
  folders: Folder[];
  onToast: (msg: string, kind?: "error" | "info") => void;
}

export function PlanningView({ folders, onToast }: Props) {
  const today = localDay();
  const [exams, setExams] = useState<Exam[]>([]);
  const [sessions, setSessions] = useState<PlanSession[]>([]);
  const [editingExam, setEditingExam] = useState<Partial<Exam> | null>(null);
  const [advice, setAdvice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [opts, setOpts] = useState(() => {
    try {
      return { minutes: 120, daysOff: [6] as number[], start: "18:00", notes: "", ...JSON.parse(localStorage.getItem("claudio.plan-options") ?? "{}") };
    } catch {
      return { minutes: 120, daysOff: [6] as number[], start: "18:00", notes: "" };
    }
  });
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const folderName = (id: string | null) => (id ? folders.find((f) => f.id === id)?.name ?? null : null);

  const upcoming = exams.filter((e) => e.date >= today);
  const lastExam = upcoming.length ? upcoming[upcoming.length - 1].date : addDays(today, 13);
  const horizonEnd = lastExam > addDays(today, 13) ? lastExam : addDays(today, 13);

  const reload = () => {
    api.listExams().then(setExams).catch((e) => onToast(errorMessage(e)));
    api.listPlan(addDays(today, -7), addDays(today, 120)).then(setSessions).catch((e) => onToast(errorMessage(e)));
  };
  useEffect(reload, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try {
      localStorage.setItem("claudio.plan-options", JSON.stringify(opts));
    } catch {
      /* stockage indisponible */
    }
  }, [opts]);

  const generate = async () => {
    setGenerating(true);
    try {
      const r = await api.generatePlan({
        today,
        minutes_per_day: opts.minutes,
        days_off: opts.daysOff,
        preferred_start: opts.start || null,
        notes: opts.notes.trim() || null,
      });
      setAdvice(r.advice);
      onToast(`Planning prêt : ${r.sessions.length} séances jusqu'au ${toDate(lastExam).toLocaleDateString("fr-FR")}.`, "info");
      reload();
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setGenerating(false);
    }
  };

  const toggleDone = async (s: PlanSession) => {
    setSessions((list) => list.map((x) => (x.id === s.id ? { ...x, done: !s.done } : x)));
    api.setSessionDone(s.id, !s.done).catch((e) => onToast(errorMessage(e)));
  };

  const removeSession = async (s: PlanSession) => {
    setSessions((list) => list.filter((x) => x.id !== s.id));
    api.deleteSession(s.id).catch((e) => onToast(errorMessage(e)));
  };

  // Jours affichés : d'aujourd'hui jusqu'au dernier examen (au moins 14 jours).
  const days = useMemo(() => {
    const n = Math.min(120, daysBetween(today, horizonEnd)) + 1;
    return Array.from({ length: n }, (_, i) => addDays(today, i));
  }, [today, horizonEnd]);
  const byDay = useMemo(() => {
    const m = new Map<string, PlanSession[]>();
    for (const s of sessions) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    return m;
  }, [sessions]);
  const examsByDay = useMemo(() => {
    const m = new Map<string, Exam[]>();
    for (const e of exams) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return m;
  }, [exams]);
  const overdue = sessions.filter((s) => s.date < today && !s.done);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-white/5 px-4 py-3 md:px-6">
        <CalendarClock size={18} className="text-claude" />
        <h1 className="text-sm font-semibold">Planning de révision</h1>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-6xl grid-cols-1 2xl:max-w-[1500px] gap-5 px-4 py-5 md:grid-cols-[340px_minmax(0,1fr)] md:px-6">
          {/* Colonne gauche : Pomodoro, examens, générateur */}
          <div className="space-y-5">
            <PomodoroCard />

            <section className="glass rounded-2xl p-4">
              <div className="mb-3 flex items-center gap-2">
                <span className="text-sm font-semibold">Examens</span>
                <button
                  onClick={() => setEditingExam({ title: "", date: addDays(today, 14), importance: 2, folder_id: null, notes: "" })}
                  className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-ink-300 hover:bg-white/5 hover:text-ink-100"
                >
                  <Plus size={13} /> Ajouter
                </button>
              </div>
              <AnimatePresence>
                {editingExam && (
                  <ExamForm
                    key="form"
                    exam={editingExam}
                    folders={folders}
                    onCancel={() => setEditingExam(null)}
                    onSave={async (e) => {
                      try {
                        await api.saveExam(e as Exam);
                        setEditingExam(null);
                        reload();
                      } catch (err) {
                        onToast(errorMessage(err));
                      }
                    }}
                  />
                )}
              </AnimatePresence>
              {upcoming.length === 0 && !editingExam && (
                <p className="text-xs leading-relaxed text-ink-500">Ajoute tes partiels, DS ou examens : l'IA construira ton planning à partir de leurs dates et de ta progression.</p>
              )}
              <div className="space-y-1.5">
                {upcoming.map((e) => {
                  const left = daysBetween(today, e.date);
                  const urgent = left <= 3 ? "#f87171" : left <= 10 ? "#fbbf24" : "#5fbf8f";
                  return (
                    <div key={e.id} className="group flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-white/[0.03]">
                      <Ephemeride date={e.date} left={left} color={urgent} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink-100">{e.title}</span>
                        <span className="block truncate text-[11px] text-ink-500">
                          {toDate(e.date).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })}
                          {folderName(e.folder_id) ? ` · ${folderName(e.folder_id)}` : ""} · {"★".repeat(e.importance)}
                        </span>
                      </span>
                      <button onClick={() => setEditingExam(e)} className="rounded p-1 text-ink-500 opacity-0 hover:text-ink-100 group-hover:opacity-100" title="Modifier">
                        <Pencil size={13} />
                      </button>
                      <button
                        onClick={async () => {
                          await api.deleteExam(e.id).catch((err) => onToast(errorMessage(err)));
                          reload();
                        }}
                        className="rounded p-1 text-ink-500 opacity-0 hover:text-red-300 group-hover:opacity-100"
                        title="Supprimer"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="glass space-y-3 rounded-2xl p-4">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Sparkles size={15} className="text-fusion" /> Planning par l'IA
              </div>
              <label className="block text-xs text-ink-300">
                Temps de travail par jour : <b className="text-ink-100">{minutesLabel(opts.minutes)}</b>
                <input
                  type="range"
                  min={30}
                  max={480}
                  step={15}
                  value={opts.minutes}
                  onChange={(e) => setOpts({ ...opts, minutes: Number(e.target.value) })}
                  className="mt-1.5 w-full accent-claude"
                />
              </label>
              <div className="text-xs text-ink-300">
                Jours de repos
                <div className="mt-1.5 flex gap-1">
                  {DAYS_SHORT.map((d, i) => {
                    const off = opts.daysOff.includes(i);
                    return (
                      <button
                        key={i}
                        onClick={() => setOpts({ ...opts, daysOff: off ? opts.daysOff.filter((x: number) => x !== i) : [...opts.daysOff, i] })}
                        className={`h-8 flex-1 rounded-lg text-xs font-semibold ${off ? "bg-ink-700 text-ink-500 line-through" : "bg-white/5 text-ink-200"}`}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-300">
                Je commence vers
                <input
                  type="time"
                  value={opts.start}
                  onChange={(e) => setOpts({ ...opts, start: e.target.value })}
                  className="rounded-lg bg-ink-900 px-2 py-1 text-ink-100 outline-none ring-1 ring-ink-700"
                />
              </label>
              <textarea
                value={opts.notes}
                onChange={(e) => setOpts({ ...opts, notes: e.target.value })}
                rows={2}
                placeholder="Contraintes ou priorités (facultatif) — ex. « pas le mercredi soir », « je bloque sur la cardio »"
                className="w-full resize-none rounded-lg bg-ink-900 px-3 py-2 text-xs text-ink-100 outline-none ring-1 ring-ink-700 placeholder:text-ink-600"
              />
              <motion.button
                whileTap={{ scale: 0.97 }}
                onClick={generate}
                disabled={generating || upcoming.length === 0}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-claude py-2.5 text-sm font-semibold text-ink-950 disabled:opacity-50"
              >
                {generating ? <LogoPulse size={16} /> : <Sparkles size={15} />}
                {generating ? "L'IA prépare ton planning…" : sessions.some((s) => s.source === "ia" && s.date >= today) ? "Regénérer mon planning" : "Générer mon planning"}
              </motion.button>
              <p className="text-[11px] leading-relaxed text-ink-500">
                L'IA tient compte de tes examens, de tes cartes à revoir et de tes scores aux QCM et exercices. Tes séances ajoutées à la main et celles déjà faites sont conservées.
              </p>
            </section>
          </div>

          {/* Colonne droite : séances */}
          <div className="min-w-0 space-y-4">
            <AnimatePresence>
              {advice && (
                <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-2xl border border-fusion/25 bg-fusion/[0.06] p-4">
                  <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-fusion">
                    <Sparkles size={13} /> Conseils de ton coach
                    <button onClick={() => setAdvice(null)} className="ml-auto text-ink-500 hover:text-ink-100">
                      <X size={13} />
                    </button>
                  </div>
                  <div className="text-sm">
                    <Markdown text={advice} />
                  </div>
                </motion.section>
              )}
            </AnimatePresence>

            {overdue.length > 0 && (
              <p className="rounded-xl bg-piege/10 px-3 py-2 text-xs text-piege">
                {overdue.length} séance{overdue.length > 1 ? "s" : ""} passée{overdue.length > 1 ? "s" : ""} non cochée{overdue.length > 1 ? "s" : ""}. Regénère le planning pour les redistribuer.
              </p>
            )}

            {days.map((day) => {
              const list = byDay.get(day) ?? [];
              const dayExams = examsByDay.get(day) ?? [];
              const total = list.reduce((a, s) => a + s.minutes, 0);
              const done = list.filter((s) => s.done).reduce((a, s) => a + s.minutes, 0);
              if (!list.length && !dayExams.length && day !== today && addingTo !== day) return null;
              return (
                <section key={day}>
                  <div className="mb-2 flex items-center gap-2">
                    <span className={`text-sm font-semibold first-letter:uppercase ${day === today ? "text-claude" : "text-ink-200"}`}>{dayTitle(day, today)}</span>
                    {total > 0 && (
                      <span className="text-[11px] text-ink-500">
                        {minutesLabel(done)} / {minutesLabel(total)}
                      </span>
                    )}
                    {total > 0 && (
                      <span className="h-1 max-w-24 flex-1 overflow-hidden rounded-full bg-ink-800">
                        <motion.span className="block h-full bg-saver" animate={{ width: `${(done / total) * 100}%` }} />
                      </span>
                    )}
                    <button onClick={() => setAddingTo(addingTo === day ? null : day)} className="ml-auto rounded-md p-1 text-ink-500 hover:bg-white/5 hover:text-ink-100" title="Ajouter une séance">
                      <CalendarPlus size={14} />
                    </button>
                  </div>
                  {dayExams.map((e) => (
                    <div key={e.id} className="mb-2 flex items-center gap-2 rounded-xl border border-alerte/30 bg-alerte/10 px-3 py-2 text-sm text-red-200">
                      <Flame size={14} /> Examen : <b>{e.title}</b>
                    </div>
                  ))}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(250px,1fr))]">
                    {list.map((s, i) => (
                      <SessionCard key={s.id} s={s} index={i} folder={folderName(s.folder_id)} onToggle={() => toggleDone(s)} onDelete={() => removeSession(s)} />
                    ))}
                    {addingTo === day && (
                      <SessionForm
                        day={day}
                        onCancel={() => setAddingTo(null)}
                        onSave={async (x) => {
                          try {
                            await api.saveSession(x);
                            setAddingTo(null);
                            reload();
                          } catch (e) {
                            onToast(errorMessage(e));
                          }
                        }}
                      />
                    )}
                    {day === today && !list.length && addingTo !== day && <p className="text-xs text-ink-500">Rien de prévu aujourd'hui.</p>}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Couleur de post-it stable pour une matière (sinon pour le type de séance). */
const POSTIT = ["#ecd98c", "#e9b8c0", "#b7cbe8", "#c0dcb0", "#ebc49c", "#cfc1ea"];
function postitColor(key: string) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return POSTIT[h % POSTIT.length];
}

/** Page d'éphéméride : mois en haut, jour en grand, compte à rebours dessous. */
function Ephemeride({ date, left, color }: { date: string; left: number; color: string }) {
  const d = toDate(date);
  return (
    <span className="ephemeride shrink-0" aria-label={`${left === 0 ? "Aujourd'hui" : `Dans ${left} jours`}, le ${d.toLocaleDateString("fr-FR")}`}>
      <span className="ephemeride-top" style={{ background: color }}>
        {d.toLocaleDateString("fr-FR", { month: "short" }).replace(".", "")}
      </span>
      <span className="font-serif text-[22px] leading-[26px] text-[#1f1e1c]">{d.getDate()}</span>
      <span className="text-[10px] font-semibold leading-3 text-[#8a8478]">{left === 0 ? "auj." : `J-${left}`}</span>
    </span>
  );
}

function SessionCard({ s, folder, index, onToggle, onDelete }: { s: PlanSession; folder: string | null; index: number; onToggle: () => void; onDelete: () => void }) {
  const k = KIND[s.kind] ?? KIND.revision;
  const pomo = usePomodoro();
  const active = pomo.sessionId === s.id && pomo.phase === "work";
  const tilt = [-0.8, 0.6, -0.3, 0.9][index % 4];
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: s.done ? 0.5 : 1, y: 0, rotate: tilt }}
      whileHover={{ rotate: 0, y: -2 }}
      className={`postit group relative flex min-h-[132px] flex-col gap-1.5 px-3.5 pb-3 pt-4 ${active ? "ring-2 ring-claude ring-offset-2 ring-offset-ink-900" : ""}`}
      style={{ ["--postit" as string]: postitColor(s.folder_id ?? s.kind) }}
    >
      <div className="flex items-start gap-2">
        <button
          onClick={onToggle}
          className={`mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[4px] border-[1.5px] max-md:h-7 max-md:w-7 ${s.done ? "border-[#2b2a27] bg-[#2b2a27] text-[#f5f0e4]" : "border-[#2b2a27]/50 hover:border-[#2b2a27]"}`}
          title={s.done ? "Marquer comme à faire" : "Marquer comme faite"}
        >
          {s.done && <Check size={12} strokeWidth={3} className="animate-pop-in" />}
        </button>
        <div className={`min-w-0 flex-1 text-[14px] font-semibold leading-snug text-[#1f1e1c] ${s.done ? "line-through" : ""}`}>{s.title}</div>
        <button onClick={onDelete} className="shrink-0 rounded p-0.5 text-[#2b2a27]/50 opacity-0 hover:text-red-800 group-hover:opacity-100 max-md:p-2" title="Supprimer">
          <Trash2 size={13} />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-[26px] text-[11.5px] max-md:pl-9 text-[#2b2a27]/70">
        {s.start && <span className="font-semibold tabular-nums text-[#2b2a27]">{s.start.replace(":", "h")}</span>}
        <span>{minutesLabel(s.minutes)}</span>
        <span className="inline-flex items-center gap-1">
          <k.icon size={11} /> {k.label}
        </span>
        {folder && <span className="truncate">· {folder}</span>}
      </div>
      {s.details && !s.done && <p className="line-clamp-3 pl-[26px] max-md:pl-9 font-serif text-[13px] leading-snug text-[#2b2a27]/85">{s.details}</p>}
      {!s.done && (
        <button
          onClick={() => pomo.start({ label: s.title, sessionId: s.id, folderId: s.folder_id })}
          className="mt-auto inline-flex items-center gap-1 self-end rounded-md bg-[#2b2a27] px-2.5 py-1 text-[11px] font-medium text-[#f5f0e4] transition hover:bg-[#1f1e1c] max-md:min-h-10 max-md:px-3 max-md:text-[13px]"
          title="Lancer un Pomodoro sur cette séance"
        >
          <Play size={10} fill="currentColor" /> Go
        </button>
      )}
    </motion.div>
  );
}

function SessionForm({ day, onCancel, onSave }: { day: string; onCancel: () => void; onSave: (s: { date: string; start: string | null; minutes: number; title: string; kind: SessionKind }) => void }) {
  const [title, setTitle] = useState("");
  const [minutes, setMinutes] = useState(50);
  const [start, setStart] = useState("");
  const [kind, setKind] = useState<SessionKind>("revision");
  return (
    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="space-y-2 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Quoi ? ex. « Flashcards cardio »" className="w-full rounded-lg bg-ink-900 px-3 py-1.5 text-sm outline-none ring-1 ring-ink-700" />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select value={kind} onChange={(e) => setKind(e.target.value as SessionKind)} className="rounded-lg bg-ink-900 px-2 py-1.5 outline-none ring-1 ring-ink-700">
          {Object.entries(KIND).map(([id, k]) => (
            <option key={id} value={id}>
              {k.label}
            </option>
          ))}
        </select>
        <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="rounded-lg bg-ink-900 px-2 py-1.5 outline-none ring-1 ring-ink-700" />
        <input type="number" min={5} max={480} step={5} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="w-20 rounded-lg bg-ink-900 px-2 py-1.5 outline-none ring-1 ring-ink-700" />
        <span className="text-ink-500">min</span>
        <button onClick={onCancel} className="ml-auto rounded-lg px-2.5 py-1.5 text-ink-400 hover:bg-white/5">
          Annuler
        </button>
        <button
          disabled={!title.trim()}
          onClick={() => onSave({ date: day, start: start || null, minutes, title: title.trim(), kind })}
          className="rounded-lg bg-ink-100 px-3 py-1.5 font-semibold text-ink-950 disabled:opacity-40"
        >
          Ajouter
        </button>
      </div>
    </motion.div>
  );
}

function ExamForm({ exam, folders, onCancel, onSave }: { exam: Partial<Exam>; folders: Folder[]; onCancel: () => void; onSave: (e: Partial<Exam>) => void }) {
  const [e, setE] = useState(exam);
  return (
    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="mb-3 space-y-2 overflow-hidden rounded-xl bg-white/[0.03] p-3">
      <input
        autoFocus
        value={e.title ?? ""}
        onChange={(x) => setE({ ...e, title: x.target.value })}
        placeholder="ex. Partiel de cardiologie"
        className="w-full rounded-lg bg-ink-900 px-3 py-1.5 text-sm outline-none ring-1 ring-ink-700"
      />
      <div className="flex flex-wrap gap-2 text-xs">
        <input type="date" value={e.date ?? ""} onChange={(x) => setE({ ...e, date: x.target.value })} className="rounded-lg bg-ink-900 px-2 py-1.5 outline-none ring-1 ring-ink-700" />
        <select value={e.folder_id ?? ""} onChange={(x) => setE({ ...e, folder_id: x.target.value || null })} className="min-w-0 flex-1 rounded-lg bg-ink-900 px-2 py-1.5 outline-none ring-1 ring-ink-700">
          <option value="">Matière (dossier) : aucune</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center gap-2 text-xs text-ink-400">
        Importance
        {[1, 2, 3].map((i) => (
          <button key={i} onClick={() => setE({ ...e, importance: i })} className={`text-base ${i <= (e.importance ?? 2) ? "text-piege" : "text-ink-700"}`}>
            ★
          </button>
        ))}
      </div>
      <input
        value={e.notes ?? ""}
        onChange={(x) => setE({ ...e, notes: x.target.value })}
        placeholder="Notes (chapitres au programme, coefficient…)"
        className="w-full rounded-lg bg-ink-900 px-3 py-1.5 text-xs outline-none ring-1 ring-ink-700"
      />
      <div className="flex justify-end gap-2 text-xs">
        <button onClick={onCancel} className="rounded-lg px-3 py-1.5 text-ink-400 hover:bg-white/5">
          Annuler
        </button>
        <button disabled={!e.title?.trim() || !e.date} onClick={() => onSave(e)} className="rounded-lg bg-ink-100 px-3 py-1.5 font-semibold text-ink-950 disabled:opacity-40">
          Enregistrer
        </button>
      </div>
    </motion.div>
  );
}

/** Grand minuteur Pomodoro avec statistiques. */
function PomodoroCard() {
  const p = usePomodoro();
  const R = 70;
  const C = 2 * Math.PI * R;
  const progress = p.total ? 1 - p.remaining / p.total : 0;
  const color = PHASE_COLOR[p.phase];
  const maxDay = Math.max(1, ...(p.stats?.by_day.map((d) => d[1]) ?? [1]));
  return (
    <section className="glass rounded-2xl p-4">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Timer size={15} style={{ color }} /> Pomodoro
        {p.stats && p.stats.streak_days > 0 && (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-claude/15 px-2 py-0.5 text-[11px] text-claude">
            <Flame size={11} /> {p.stats.streak_days} j
          </span>
        )}
      </div>
      <div className="relative mx-auto my-3 h-44 w-44">
        <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90">
          <circle cx="80" cy="80" r={R} fill="none" stroke="var(--color-ink-800)" strokeWidth="8" />
          <motion.circle cx="80" cy="80" r={R} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={C} animate={{ strokeDashoffset: C * (1 - progress) }} transition={{ duration: 0.5 }} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-3xl font-semibold tabular-nums">{fmtClock(p.remaining)}</span>
          <span className="text-[11px]" style={{ color }}>
            {PHASE_LABEL[p.phase]}
            {!p.running && p.phase !== "idle" ? " · en pause" : ""}
          </span>
          {p.label && <span className="mt-0.5 max-w-[120px] truncate text-[10px] text-ink-500">{p.label}</span>}
        </div>
      </div>
      <div className="mb-3 flex justify-center gap-1.5">
        {Array.from({ length: p.cycles }, (_, i) => (
          <span key={i} className={`h-1.5 w-5 rounded-full ${i < p.cycle ? "bg-claude" : "bg-ink-700"}`} />
        ))}
      </div>
      <div className="flex justify-center gap-2">
        {p.phase === "idle" ? (
          <motion.button whileTap={{ scale: 0.95 }} onClick={() => p.start()} className="inline-flex items-center gap-2 rounded-xl bg-claude px-5 py-2 text-sm font-semibold text-ink-950">
            <Play size={14} fill="currentColor" /> Démarrer
          </motion.button>
        ) : (
          <>
            {p.running ? (
              <button onClick={p.pause} className="rounded-xl bg-white/10 p-2.5 text-ink-100 hover:bg-white/15" title="Pause">
                <Pause size={16} />
              </button>
            ) : (
              <button onClick={p.resume} className="rounded-xl bg-claude p-2.5 text-ink-950" title="Reprendre">
                <Play size={16} fill="currentColor" />
              </button>
            )}
            <button onClick={p.skip} className="rounded-xl bg-white/5 p-2.5 text-ink-300 hover:bg-white/10" title="Passer à l'étape suivante">
              <SkipForward size={16} />
            </button>
            <button onClick={p.stop} className="rounded-xl bg-white/5 p-2.5 text-ink-300 hover:bg-white/10 hover:text-red-300" title="Arrêter">
              <Square size={14} fill="currentColor" />
            </button>
          </>
        )}
      </div>
      {p.stats && (
        <div className="mt-4 border-t border-white/5 pt-3">
          <div className="mb-2 flex justify-between text-[11px] text-ink-400">
            <span>
              Aujourd'hui : <b className="text-ink-100">{minutesLabel(p.stats.today_minutes)}</b> ({p.stats.today_count} 🍅)
            </span>
            <span>
              7 jours : <b className="text-ink-100">{minutesLabel(p.stats.week_minutes)}</b>
            </span>
          </div>
          <div className="flex h-10 items-end gap-1">
            {p.stats.by_day.map(([d, m]) => (
              <span key={d} title={`${d} : ${m} min`} className="flex-1 rounded-sm bg-claude/70" style={{ height: `${Math.max(4, (m / maxDay) * 100)}%`, opacity: m ? 1 : 0.15 }} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** Pastille flottante quand un Pomodoro tourne et qu'on est sur une autre vue. */
export function PomodoroPill({ onOpen, mobile }: { onOpen: () => void; mobile: boolean }) {
  const p = usePomodoro();
  if (p.phase === "idle") return null;
  const color = PHASE_COLOR[p.phase];
  return (
    <motion.button
      initial={{ opacity: 0, y: 10, scale: 0.9 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      onClick={onOpen}
      className={`glass fixed z-40 inline-flex items-center gap-2 rounded-full py-1.5 pl-2 pr-3 text-xs shadow-xl ${mobile ? "right-3 top-[calc(env(safe-area-inset-top)+4rem)] min-h-9" : "bottom-5 left-[84px]"}`}
      title="Ouvrir le Pomodoro"
    >
      <span className="relative grid h-5 w-5 place-items-center">
        {p.running && <span className="absolute inset-0 animate-ping rounded-full opacity-40" style={{ background: color }} />}
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
      </span>
      <span className="font-mono font-semibold tabular-nums">{fmtClock(p.remaining)}</span>
      <span className="text-ink-400">{PHASE_LABEL[p.phase]}</span>
    </motion.button>
  );
}
