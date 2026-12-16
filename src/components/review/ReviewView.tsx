import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { isRemote } from "../../lib/bridge";
import { Check, ClipboardList, Clock, Download, GraduationCap, Layers3, NotebookPen, Pencil, Play, Plus, RotateCcw, Search, Trash2, X } from "lucide-react";
import { api, errorMessage } from "../../lib/api";
import type { Card, CardFilter, ExerciseSet, Folder, MissedQuestion, Quiz } from "../../lib/types";
import { ExerciseRunner } from "./ExerciseRunner";
import { FlashcardDeck, formatInterval } from "./FlashcardDeck";
import { QuizRunner } from "./QuizRunner";
import { isScienceFolder } from "../../lib/paper";

type Tab = "cards" | "quiz" | "exercises" | "missed";
type Session =
  | { type: "cards"; cards: Card[]; title: string }
  | { type: "quiz"; quiz: Quiz }
  | { type: "missed"; items: MissedQuestion[] }
  | { type: "exercises"; set: ExerciseSet };

interface Props {
  folders: Folder[];
  openQuiz?: { quiz: Quiz; nonce: number } | null;
  openExercises?: { set: ExerciseSet; nonce: number } | null;
  onOpenPage: (pdfId: string, page: number) => void;
  onToast: (msg: string, kind?: "error" | "info") => void;
  onDueChanged: () => void;
}

/** Paquet de cartes posé sur la table : l'épaisseur suit le nombre de cartes, celles à réviser dépassent. */
function DeckPile({ total, due }: { total: number; due: number }) {
  const layers = Math.min(7, Math.max(1, Math.ceil(total / 6)));
  const out = Math.min(3, due);
  return (
    <div aria-hidden className="relative h-[78px] w-[104px] shrink-0 max-md:hidden">
      {Array.from({ length: layers }, (_, i) => (
        <span key={i} className="deck-card absolute inset-x-0 bottom-0 h-[62px]" style={{ transform: `translateY(${-i * 2.5}px)` }} />
      ))}
      {Array.from({ length: out }, (_, i) => (
        <span
          key={"d" + i}
          className="deck-card deck-due absolute inset-x-0 bottom-0 h-[62px]"
          style={{ transform: `translate(${12 + i * 5}px, ${-layers * 2.5 + 4 - i * 2}px) rotate(${5 + i * 3}deg)`, zIndex: 0 }}
        />
      ))}
      <span className="deck-card absolute inset-x-0 bottom-0 z-10 grid h-[62px] place-items-center font-serif text-[22px] text-[#2b2a27]" style={{ transform: `translateY(${-layers * 2.5}px)` }}>
        {total}
      </span>
    </div>
  );
}

/** Copie d'examen (QCM ou série d'exercices) : papier selon la matière, agrafe, note entourée en rouge. */
function ExamCopy(p: {
  science: boolean;
  kind: string;
  title: string;
  meta: string;
  grade: number | null;
  action: string;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <motion.div
      variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}
      className={`bristol exam-copy ${p.science ? "grid-paper" : ""} group relative flex min-h-[190px] flex-col px-5 pb-4 pl-11 pt-6 transition duration-300 hover:-translate-y-1 hover:rotate-[0.4deg]`}
    >
      <span aria-hidden className="staple" />
      <span className="text-[10.5px] uppercase tracking-[0.14em] text-[#8a8478]">{p.kind}</span>
      <p className="mt-1 line-clamp-2 pr-16 font-serif text-[17px] leading-[22px] text-[#1f1e1c]">{p.title}</p>
      <p className="mt-1 text-[12px] leading-[22px] text-[#6b665c]">{p.meta}</p>
      {p.grade != null && (
        <span className="grade-circle absolute right-4 top-4" title={`${p.grade.toLocaleString("fr-FR")} sur 20`}>
          {Math.round(p.grade * 10) / 10}
          <small>/20</small>
        </span>
      )}
      <div className="mt-auto flex items-center gap-2 pt-4">
        <motion.button whileTap={{ scale: 0.96 }} onClick={p.onOpen} className="inline-flex items-center gap-2 rounded-md bg-[#2b2a27] px-3.5 py-1.5 text-[13px] font-medium text-[#f5f0e4] transition hover:bg-[#1f1e1c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude">
          <Play size={12} fill="currentColor" /> {p.action}
        </motion.button>
        <button onClick={p.onDelete} className="ml-auto rounded-md p-1.5 text-[#8a8478] opacity-0 transition hover:text-red-700 group-hover:opacity-100 focus-visible:opacity-100" title="Supprimer">
          <Trash2 size={14} />
        </button>
      </div>
    </motion.div>
  );
}

/** Texte à trous affiché dans la liste : la réponse surlignée à la place de {{…}}. */
function clozeInline(text: string) {
  return text.split(/\{\{(.+?)\}\}/g).map((part, i) => (i % 2 ? <span key={i} className="cloze-chip">{part}</span> : part));
}

/** Répartition du paquet : à réviser, nouvelles, planifiées (une couleur par état, légende écrite). */
function DeckBar({ due, fresh, total }: { due: number; fresh: number; total: number }) {
  const later = Math.max(0, total - due - fresh);
  const parts = [
    { n: due, label: "à réviser", cls: "bg-claude" },
    { n: fresh, label: "nouvelles", cls: "bg-gemini" },
    { n: later, label: "planifiées", cls: "bg-ink-500" },
  ].filter((x) => x.n > 0);
  return (
    <div className="mt-4 max-w-md">
      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.map((x) => `${x.n} ${x.label}`).join(", ")}>
        {parts.map((x) => (
          <motion.span key={x.label} initial={{ flexGrow: 0 }} animate={{ flexGrow: x.n }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }} className={`${x.cls} basis-0 first:rounded-l-full last:rounded-r-full`} />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-400">
        {parts.map((x) => (
          <span key={x.label} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={`h-2 w-2 rounded-sm ${x.cls}`} />
            <span className="tabular-nums text-ink-200">{x.n}</span> {x.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function ReviewView({ folders, openQuiz, openExercises, onOpenPage, onToast, onDueChanged }: Props) {
  const isScience = (folderId: string | null) => isScienceFolder(folders, folderId);
  const [tab, setTab] = useState<Tab>("cards");
  const [cards, setCards] = useState<Card[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [missed, setMissed] = useState<MissedQuestion[]>([]);
  const [exerciseSets, setExerciseSets] = useState<ExerciseSet[]>([]);
  const [deck, setDeck] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [chrono, setChrono] = useState(false);
  const [exam, setExam] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ front: "", back: "" });
  const [adding, setAdding] = useState(false);

  const reload = () => {
    api.listCards().then(setCards).catch((e) => onToast(errorMessage(e)));
    api.listQuizzes().then(setQuizzes).catch(() => {});
    api.missedQuestions().then(setMissed).catch(() => {});
    api.listExerciseSets().then(setExerciseSets).catch(() => {});
  };
  useEffect(reload, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (openQuiz) {
      setTab("quiz");
      setSession({ type: "quiz", quiz: openQuiz.quiz });
    }
  }, [openQuiz?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (openExercises) {
      setTab("exercises");
      setSession({ type: "exercises", set: openExercises.set });
    }
  }, [openExercises?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dossiers « paquets » : chaque dossier compte les cartes de tout son sous-arbre.
  const subtree = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const f of folders) {
      const ids = new Set([f.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const g of folders) if (g.parent_id && ids.has(g.parent_id) && !ids.has(g.id)) (ids.add(g.id), (grew = true));
      }
      m.set(f.id, ids);
    }
    return m;
  }, [folders]);

  const now = Date.now();
  const inDeck = (c: Card, d: string | null) => d === null || (!!c.folder_id && !!subtree.get(d)?.has(c.folder_id));
  const counts = (d: string | null) => {
    const list = cards.filter((c) => inDeck(c, d));
    return { total: list.length, due: list.filter((c) => c.state !== 0 && c.due <= now).length, fresh: list.filter((c) => c.state === 0).length };
  };
  const current = counts(deck);
  const filter: CardFilter = deck ? { folder_id: deck } : {};
  const deckName = deck ? folders.find((f) => f.id === deck)?.name ?? "Paquet" : "Toutes les cartes";

  const start = async () => {
    try {
      const due = await api.dueCards(filter);
      if (due.length === 0) return onToast("Rien à réviser pour l'instant dans ce paquet. Reviens plus tard !", "info");
      setSession({ type: "cards", cards: due, title: deckName });
    } catch (e) {
      onToast(errorMessage(e));
    }
  };

  const exportAnki = async () => {
    const path = await saveDialog({ defaultPath: `claudio-${deckName}.csv`, filters: [{ name: "CSV Anki", extensions: ["csv", "txt"] }] });
    if (!path) return;
    try {
      const n = await api.exportAnki(deck ? filter : null, path);
      onToast(`${n} cartes exportées. Dans Anki : Fichier → Importer.`, "info");
    } catch (e) {
      onToast(errorMessage(e));
    }
  };

  const shownCards = cards.filter((c) => inDeck(c, deck) && (!query || (c.front + " " + c.back).toLowerCase().includes(query.toLowerCase())));

  if (session) {
    const exit = () => {
      setSession(null);
      reload();
      onDueChanged();
    };
    if (session.type === "exercises") {
      const ex = session.set;
      return (
        <ExerciseRunner
          key={ex.id}
          set={ex}
          onExit={exit}
          onChanged={reload}
          onToast={onToast}
          onOpenPage={ex.pdf_id ? (page) => onOpenPage(ex.pdf_id!, page) : undefined}
        />
      );
    }
    if (session.type === "cards")
      return <FlashcardDeck cards={session.cards} title={session.title} onExit={exit} onReviewed={onDueChanged} onOpenPage={onOpenPage} onToast={onToast} />;
    const record = (quizId: string, index: number, answer: string[], score: number) =>
      api.recordQuizAnswer(quizId, index, answer, score).catch((e) => onToast(errorMessage(e)));
    if (session.type === "quiz") {
      const q = session.quiz;
      return (
        <QuizRunner
          title={q.title}
          intro={q.data.intro}
          kind={q.kind}
          chrono={chrono}
          exam={exam}
          items={q.data.questions.map((question, index) => ({ question, index, quizId: q.id }))}
          onAnswer={record}
          onExit={exit}
          onOpenPage={q.pdf_id ? (page) => onOpenPage(q.pdf_id!, page) : undefined}
        />
      );
    }
    return (
      <QuizRunner
        title="Questions ratées à revoir"
        kind="qcm"
        chrono={chrono}
        items={session.items.map((m) => ({ question: { ...m.question, context: m.question.context || m.intro }, index: m.question_index, quizId: m.quiz_id }))}
        onAnswer={record}
        onExit={exit}
      />
    );
  }

  const TABS: { id: Tab; label: string; icon: typeof Layers3; badge?: number }[] = [
    { id: "cards", label: "Flashcards", icon: Layers3, badge: counts(null).due },
    { id: "quiz", label: "QCM & dossiers", icon: ClipboardList },
    { id: "exercises", label: "Exercices", icon: NotebookPen },
    { id: "missed", label: "À revoir", icon: RotateCcw, badge: missed.length },
  ];

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-white/5 px-3 py-3 md:px-6">
        <GraduationCap size={18} className="text-claude" />
        <h1 className="mr-4 hidden shrink-0 text-sm font-semibold md:block">Espace révision</h1>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`relative inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-1.5 text-sm transition max-md:min-h-10 ${tab === t.id ? "text-ink-100" : "text-ink-400 hover:text-ink-200"}`}>
            {tab === t.id && <motion.span layoutId="review-tab" className="absolute inset-0 rounded-lg bg-white/[0.07]" />}
            <t.icon size={14} className="relative" />
            <span className="relative">{t.label}</span>
            {!!t.badge && <span className="relative rounded-full bg-claude/20 px-1.5 text-[10px] font-bold text-claude">{t.badge}</span>}
          </button>
        ))}
        <button
          onClick={() => setExam((c) => !c)}
          className={`ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs max-md:min-h-10 ${exam ? "bg-fusion/15 text-fusion" : "text-ink-400 hover:text-ink-200"}`}
          title="Mode partiel : aucune correction pendant l'épreuve, corrigé complet à la fin"
        >
          <GraduationCap size={13} /> Mode partiel {exam ? "activé" : "désactivé"}
        </button>
        <button onClick={() => setChrono((c) => !c)} className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs max-md:min-h-10 ${chrono ? "bg-claude/15 text-claude" : "text-ink-400 hover:text-ink-200"}`} title="Mode examen chronométré pour les QCM">
          <Clock size={13} /> Chrono {chrono ? "activé" : "désactivé"}
        </button>
      </div>

      <AnimatePresence initial={false}>
        <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex-row">
          {tab === "cards" && (
            <>
              <aside className="w-full shrink-0 border-b border-white/5 p-3 md:bg-ink-950 max-md:flex max-md:gap-2 max-md:overflow-x-auto max-md:[scrollbar-width:none] md:max-h-none md:w-64 md:overflow-y-auto md:border-b-0 md:border-r">
                {[null, ...folders.filter((f) => !f.parent_id), ...folders.filter((f) => f.parent_id)].map((fid) => {
                  const id = fid ? fid.id : null;
                  const c = counts(id);
                  if (id && c.total === 0) return null;
                  return (
                    <button key={id ?? "all"} onClick={() => setDeck(id)} className={`mb-0.5 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm max-md:mb-0 max-md:min-h-10 max-md:w-auto max-md:max-w-[70vw] max-md:shrink-0 max-md:rounded-full max-md:border max-md:border-white/10 ${deck === id ? "bg-white/[0.07] text-ink-100" : "text-ink-300 hover:bg-white/[0.04]"}`}>
                      <span className={`min-w-0 flex-1 truncate ${fid?.parent_id ? "md:pl-3 md:text-[13px]" : ""}`}>{fid ? fid.name : "Toutes les cartes"}</span>
                      {c.due > 0 && <span className="rounded-full bg-claude/20 px-1.5 text-[10px] font-bold text-claude">{c.due}</span>}
                      {c.fresh > 0 && <span className="rounded-full bg-gemini/15 px-1.5 text-[10px] font-bold text-gemini">{c.fresh}</span>}
                    </button>
                  );
                })}
              </aside>
              <section className="min-w-0 flex-1 overflow-y-auto px-4 py-4 md:px-8 md:py-6">
                <motion.div initial={{ scale: 0.97, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="glass mb-6 flex items-center gap-6 rounded-xl p-6 max-md:flex-col max-md:items-stretch max-md:gap-4 max-md:p-5">
                  <DeckPile total={current.total} due={current.due} />
                  <div className="flex-1">
                    <h2 className="font-serif text-2xl">{deckName}</h2>
                    <p className="mt-1 text-sm text-ink-400">
                      <b className="text-claude">{current.due}</b> à réviser · <b className="text-gemini">{Math.min(current.fresh, 30)}</b> nouvelles aujourd'hui · {current.total} au total
                    </p>
                    {current.total > 0 && <DeckBar due={current.due} fresh={current.fresh} total={current.total} />}
                  </div>
                  <motion.button whileTap={{ scale: 0.97 }} onClick={start} className="inline-flex items-center justify-center gap-2 max-md:min-h-12 rounded-xl bg-claude px-6 py-3 text-sm font-semibold text-ink-950 transition hover:brightness-110">
                    <Play size={16} fill="currentColor" /> Commencer
                  </motion.button>
                </motion.div>

                <div className="mb-3 flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500" />
                    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher une carte…" className="w-full rounded-xl bg-ink-900/70 py-2 pl-8 pr-3 text-sm outline-none ring-1 ring-white/5 focus:ring-ink-600" />
                  </div>
                  <button onClick={() => (setAdding(true), setDraft({ front: "", back: "" }))} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm text-ink-300 hover:bg-white/5">
                    <Plus size={14} /> Carte
                  </button>
                  {!isRemote && <button onClick={exportAnki} disabled={!current.total} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm text-ink-300 hover:bg-white/5 disabled:opacity-40" title="Exporter en CSV compatible Anki">
                    <Download size={14} /> Anki
                  </button>}
                </div>

                {adding && (
                  <div className="glass mb-3 space-y-2 rounded-2xl p-4">
                    <textarea value={draft.front} onChange={(e) => setDraft({ ...draft, front: e.target.value })} placeholder="Recto (pour un texte à trous : {{mot caché}})" className="h-16 w-full resize-none rounded-lg bg-ink-900 p-2 text-sm outline-none" />
                    <textarea value={draft.back} onChange={(e) => setDraft({ ...draft, back: e.target.value })} placeholder="Verso" className="h-16 w-full resize-none rounded-lg bg-ink-900 p-2 text-sm outline-none" />
                    <div className="flex justify-end gap-2">
                      <button onClick={() => setAdding(false)} className="rounded-lg px-3 py-1.5 text-sm text-ink-400 hover:bg-white/5">
                        Annuler
                      </button>
                      <button
                        onClick={async () => {
                          if (!draft.front.trim()) return;
                          await api
                            .addCard({ kind: /\{\{.+?\}\}/.test(draft.front) ? "cloze" : "qa", front: draft.front, back: draft.back }, filter)
                            .catch((e) => onToast(errorMessage(e)));
                          setAdding(false);
                          reload();
                          onDueChanged();
                        }}
                        className="rounded-lg bg-ink-100 px-3 py-1.5 text-sm font-medium text-ink-950"
                      >
                        Ajouter
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  {shownCards.slice(0, 300).map((c) => (
                    <div key={c.id} className="group flex items-start gap-3 rounded-xl border border-white/[0.06] bg-ink-850 px-4 py-3 text-sm transition hover:border-white/12 hover:bg-ink-800">
                      {editing === c.id ? (
                        <div className="flex-1 space-y-2">
                          <textarea value={draft.front} onChange={(e) => setDraft({ ...draft, front: e.target.value })} className="h-14 w-full resize-none rounded-lg bg-ink-900 p-2 text-sm outline-none" />
                          <textarea value={draft.back} onChange={(e) => setDraft({ ...draft, back: e.target.value })} className="h-14 w-full resize-none rounded-lg bg-ink-900 p-2 text-sm outline-none" />
                        </div>
                      ) : (
                        <div className="min-w-0 flex-1">
                          <p className="leading-relaxed text-ink-100">{clozeInline(c.front)}</p>
                          {c.back && <p className="mt-0.5 text-[13px] text-ink-400">{c.back}</p>}
                        </div>
                      )}
                      <span className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[11px] text-ink-500">
                        {c.page != null && <span className="tabular-nums">p. {c.page}</span>}
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 ${c.state === 0 ? "bg-gemini/10 text-gemini" : c.due <= now ? "bg-claude/12 text-claude" : "bg-white/[0.04] text-ink-400"}`}>
                          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
                          {c.state === 0 ? "nouvelle" : c.due <= now ? "à réviser" : `dans ${formatInterval(c.due - now)}`}
                        </span>
                      </span>
                      {editing === c.id ? (
                        <>
                          <button
                            onClick={async () => {
                              await api.updateCard(c.id, draft.front, draft.back).catch((e) => onToast(errorMessage(e)));
                              setEditing(null);
                              reload();
                            }}
                            className="rounded p-1 text-saver"
                          >
                            <Check size={14} />
                          </button>
                          <button onClick={() => setEditing(null)} className="rounded p-1 text-ink-400">
                            <X size={14} />
                          </button>
                        </>
                      ) : (
                        <span className="flex opacity-0 transition group-hover:opacity-100">
                          <button onClick={() => (setEditing(c.id), setDraft({ front: c.front, back: c.back }))} className="rounded p-1 text-ink-500 hover:text-ink-100">
                            <Pencil size={13} />
                          </button>
                          <button
                            onClick={async () => {
                              await api.deleteCard(c.id).catch((e) => onToast(errorMessage(e)));
                              reload();
                              onDueChanged();
                            }}
                            className="rounded p-1 text-ink-500 hover:text-red-300"
                          >
                            <Trash2 size={13} />
                          </button>
                        </span>
                      )}
                    </div>
                  ))}
                  {shownCards.length === 0 && (
                    <p className="py-10 text-center text-sm text-ink-500">Aucune carte. Génère-en depuis un PDF ou une fiche (bouton « Générer »), ou surligne un passage du poly.</p>
                  )}
                </div>
              </section>
            </>
          )}

          {tab === "quiz" && (
            <section className="min-w-0 flex-1 overflow-y-auto px-4 py-6 md:px-8">
              {quizzes.length === 0 && <p className="py-16 text-center text-sm text-ink-500">Aucun QCM pour l'instant. Ouvre un PDF et clique sur « Générer » → Série de QRM ou Dossier clinique.</p>}
              <motion.div initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: 0.04 } } }} className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-5">
                {quizzes.map((q) => (
                  <ExamCopy
                    key={q.id}
                    science={isScience(q.folder_id)}
                    kind={q.kind === "cas" ? "Dossier progressif" : "QCM"}
                    title={q.title}
                    meta={`${q.data.questions.length} questions · ${q.attempts ? `${q.attempts} essai${q.attempts > 1 ? "s" : ""}` : "jamais fait"}`}
                    grade={q.attempts > 0 && q.avg_score != null ? q.avg_score * 20 : null}
                    action={q.attempts ? "Refaire" : "Commencer"}
                    onOpen={() => setSession({ type: "quiz", quiz: q })}
                    onDelete={async () => {
                      await api.deleteQuiz(q.id).catch((e) => onToast(errorMessage(e)));
                      reload();
                    }}
                  />
                ))}
              </motion.div>
            </section>
          )}

          {tab === "exercises" && (
            <section className="min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
              {exerciseSets.length === 0 && (
                <p className="py-16 text-center text-sm text-ink-500">
                  Aucune série d'exercices pour l'instant. Ouvre un PDF ou une fiche, clique sur « Générer » → Exercices interactifs.
                </p>
              )}
              <motion.div initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: 0.04 } } }} className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-5">
                {exerciseSets.map((x) => {
                  const n = x.data.exercises?.length ?? 0;
                  const answered = (x.answers ?? []).filter((a) => a.text?.trim() || a.images?.length).length;
                  return (
                    <ExamCopy
                      key={x.id}
                      science={isScience(x.folder_id)}
                      kind="Exercices"
                      title={x.title}
                      meta={`${n} exercices · ${x.correction ? "corrigée" : answered ? `${answered}/${n} répondus` : "à faire"}`}
                      grade={x.score}
                      action={x.correction ? "Voir la correction" : answered ? "Continuer" : "Commencer"}
                      onOpen={() => setSession({ type: "exercises", set: x })}
                      onDelete={async () => {
                        await api.deleteExerciseSet(x.id).catch((e) => onToast(errorMessage(e)));
                        reload();
                      }}
                    />
                  );
                })}
              </motion.div>
            </section>
          )}

          {tab === "missed" && (
            <section className="min-w-0 flex-1 overflow-y-auto px-4 py-6 md:px-8">
              {missed.length === 0 ? (
                <p className="py-16 text-center text-sm text-ink-500">Aucune question ratée à revoir. Bravo ! 🎯</p>
              ) : (
                <>
                  <div className="glass mb-5 flex items-center gap-4 rounded-2xl p-5">
                    <p className="flex-1 text-sm text-ink-300">
                      <b className="text-ink-100">{missed.length}</b> question{missed.length > 1 ? "s" : ""} dont ta dernière réponse n'était pas parfaite.
                    </p>
                    <motion.button whileTap={{ scale: 0.96 }} onClick={() => setSession({ type: "missed", items: missed })} className="inline-flex items-center gap-2 rounded-2xl bg-claude px-5 py-2.5 text-sm font-semibold text-ink-950">
                      <RotateCcw size={15} /> Tout refaire
                    </motion.button>
                  </div>
                  <div className="space-y-2">
                    {missed.map((m, i) => (
                      <div key={i} className="rounded-xl border border-white/5 bg-white/[0.015] px-4 py-3 text-sm">
                        <p className="text-ink-100">{m.question.stem}</p>
                        <p className="mt-1 text-[11px] text-ink-500">
                          {m.quiz_title} · dernier score {m.score.toLocaleString("fr-FR")} / 1
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
