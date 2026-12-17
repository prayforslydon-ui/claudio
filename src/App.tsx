import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { downloadBlob, isRemote, listen } from "./lib/bridge";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { AlertTriangle, CheckCircle2, Download, FileText, NotebookPen, X } from "lucide-react";
import { applyCourse, MISSING_PROMPT, restoreCourse } from "./lib/course";
import { CourseChangesDialog, type CourseDialogState } from "./components/CourseChangesDialog";
import { CourseVersionsMenu } from "./components/CourseVersionsMenu";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, errorMessage } from "./lib/api";
import { extractPdfPagesFromBytes } from "./lib/extract";
import { fromRecord, newExchange, uuid } from "./lib/format";
import type {
  ExerciseSet,
  AppView,
  Attachment,
  Card,
  ChatFlags,
  ChatLink,
  ChatStats,
  ChatSummary,
  CourseStatus,
  Exchange,
  ImageData,
  KeyStatus,
  Library,
  ModelInfo,
  Note,
  OpenDoc,
  PendingImage,
  Provider,
  Quiz,
  Settings,
  ViewMode,
} from "./lib/types";
import { useClaudioEvents as useNexusEvents } from "./hooks/useClaudioEvents";
import { Sidebar } from "./components/Sidebar";
import { ChatHeader } from "./components/ChatHeader";
import { ChatView } from "./components/ChatView";
import { Composer } from "./components/Composer";
import { SettingsModal } from "./components/SettingsModal";
import { ModelPicker } from "./components/ModelPicker";
import { Rail } from "./components/Rail";
import { DISCLAIMER, DisclaimerOnce, Hero, type GreetingContext } from "./components/Greeting";
import { HomeShelf } from "./components/HomeShelf";
import { ModelModeBar } from "./components/ModelModeBar";
import { useKeyboardOpen } from "./hooks/useKeyboardOpen";
import { prettyModel } from "./lib/format";
import { LibraryView } from "./components/LibraryView";
import { PdfViewer } from "./components/PdfViewer";
import { NoteEditor } from "./components/NoteEditor";
import { GenerateDialog, type GenerateTarget } from "./components/GenerateDialog";
import { ReviewView } from "./components/review/ReviewView";
import { DashboardView } from "./components/DashboardView";
import { CitationContext, CitationPdfContext, PreviewContext, type PreviewArtifact } from "./components/Markdown";
import { ArtifactPanel } from "./components/ArtifactPanel";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useIsMobile } from "./hooks/useIsMobile";
import { PomodoroProvider } from "./hooks/usePomodoro";
import { PlanningView, PomodoroPill } from "./components/PlanningView";
import { UpdateBanner } from "./components/UpdateBanner";
import { Onboarding } from "./components/Onboarding";

type Toast = { id: number; kind: "error" | "info"; text: string; action?: { label: string; run: () => void } };

const EMPTY_LIBRARY: Library = { folders: [], pdfs: [], notes: [] };

const VIEW_LABEL: Record<AppView, string> = {
  library: "Bibliothèque",
  atelier: "Atelier",
  review: "Révision",
  planning: "Planning",
  dashboard: "Tableau de bord",
};

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [keys, setKeys] = useState<KeyStatus>({ claude: false, gemini: false });
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [store, setStore] = useState<Record<string, Exchange>>({});
  const [stats, setStats] = useState<Record<string, ChatStats>>({});
  const [draftFlags, setDraftFlags] = useState<ChatFlags>({ caveman: false, ponytail: false, auto_fuse: true, heavy: false });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const mobile = useIsMobile();
  const keyboardOpen = useKeyboardOpen(mobile);
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia("(max-width: 767px)").matches);
  /** Téléphone : une seule colonne à la fois dans l'Atelier. */
  const [mobilePane, setMobilePane] = useState<"doc" | "chat">("chat");
  const [compacting, setCompacting] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [models, setModels] = useState<Record<Provider, ModelInfo[]>>({ claude: [], gemini: [] });
  const [modelsLoading, setModelsLoading] = useState<Record<Provider, boolean>>({ claude: false, gemini: false });

  // Studio de révision
  const [view, setView] = useState<AppView>("atelier");
  const [library, setLibrary] = useState<Library>(EMPTY_LIBRARY);
  const [openDoc, setOpenDoc] = useState<OpenDoc | null>(null);
  // Téléphone : ouvrir un document l'affiche ; envoyer une question bascule sur la discussion.
  const docKey = `${openDoc?.pdfId ?? ""}|${openDoc?.noteId ?? ""}|${openDoc?.jump ?? ""}`;
  useEffect(() => {
    if (openDoc) setMobilePane("doc");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);
  const [artifact, setArtifact] = useState<PreviewArtifact | null>(null);
  const [generating, setGenerating] = useState<Set<string>>(new Set());
  const [genTarget, setGenTarget] = useState<GenerateTarget | null>(null);
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [preset, setPreset] = useState<{ text: string; nonce: number } | null>(null);
  const [openQuiz, setOpenQuiz] = useState<{ quiz: Quiz; nonce: number } | null>(null);
  const [openExercises, setOpenExercises] = useState<{ set: ExerciseSet; nonce: number } | null>(null);
  const [dueCount, setDueCount] = useState(0);
  const [recordingActive, setRecordingActive] = useState(false);
  const dueRef = useRef(0);
  dueRef.current = dueCount;
  const [noteNonce, setNoteNonce] = useState(0);

  const toast = useCallback((text: string, kind: Toast["kind"] = "error", action?: Toast["action"]) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 10000 : 6000);
  }, []);

  const refreshKeys = useCallback(() => api.keyStatus().then(setKeys).catch((e) => toast(errorMessage(e))), [toast]);
  const refreshLibrary = useCallback(() => api.getLibrary().then(setLibrary).catch((e) => toast(errorMessage(e))), [toast]);
  const refreshDue = useCallback(() => api.dashboard().then((d) => setDueCount(d.cards_due)).catch(() => {}), []);

  // ---------- Initialisation ----------
  useEffect(() => {
    (async () => {
      try {
        const [s, k, c] = await Promise.all([api.getSettings(), api.keyStatus(), api.listChats()]);
        setSettings(s);
        setKeys(k);
        setChats(c);
        setDraftFlags({ caveman: s.default_caveman, ponytail: s.default_ponytail, auto_fuse: s.default_auto_fuse, heavy: false });
        const anyCli = s.claude_backend === "cli" || s.gemini_backend === "cli";
        if (s.onboarded && !k.claude && !k.gemini && !anyCli) setSettingsOpen(true);
      } catch (e) {
        toast(errorMessage(e));
      }
      refreshLibrary();
      refreshDue();
    })();
  }, [toast, refreshLibrary, refreshDue]);

  // Fin de génération d'une fiche (où qu'on soit dans l'app).
  useEffect(() => {
    const sub = listen<{ job_id: string }>("claudio:gen-done", ({ payload }) => {
      setGenerating((g) => {
        const n = new Set(g);
        n.delete(payload.job_id);
        return n;
      });
      refreshLibrary();
    });
    return () => {
      sub.then((un) => un());
    };
  }, [refreshLibrary]);

  // ---------- Modèles ----------
  const loadModels = useCallback((p: Provider) => {
    setModelsLoading((l) => ({ ...l, [p]: true }));
    api
      .listModels(p)
      .then((m) => setModels((x) => ({ ...x, [p]: m })))
      .catch(() => {})
      .finally(() => setModelsLoading((l) => ({ ...l, [p]: false })));
  }, []);

  const backendKey = `${settings?.claude_backend}-${settings?.gemini_backend}`;
  useEffect(() => {
    if (!settings) return;
    if (keys.claude || settings.claude_backend === "cli") loadModels("claude");
    if (keys.gemini || settings.gemini_backend === "cli") loadModels("gemini");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, loadModels, backendKey]);

  // ---------- Événements de streaming ----------
  useNexusEvents(setStore, {
    onStats: (chatId, s) => setStats((p) => ({ ...p, [chatId]: s })),
    onChatUpdated: (chat) => setChats((p) => (p.some((c) => c.id === chat.id) ? p.map((c) => (c.id === chat.id ? chat : c)) : [chat, ...p])),
  });

  // ---------- Chargement d'une conversation ----------
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    api
      .getExchanges(activeId)
      .then((records) => {
        if (cancelled) return;
        setStore((s) => {
          const next = { ...s };
          for (const r of records) if (!next[r.id]?.live) next[r.id] = fromRecord(r);
          return next;
        });
      })
      .catch((e) => toast(errorMessage(e)));
    api.getChatStats(activeId).then((s) => !cancelled && setStats((p) => ({ ...p, [activeId]: s }))).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeId, toast]);

  // ---------- Dérivés ----------
  const activeChat = chats.find((c) => c.id === activeId) ?? null;
  const flags: ChatFlags = activeChat
    ? { caveman: activeChat.caveman, ponytail: activeChat.ponytail, auto_fuse: activeChat.auto_fuse, heavy: activeChat.heavy }
    : draftFlags;
  const exchanges = useMemo(
    () => Object.values(store).filter((e) => e.chatId === activeId).sort((a, b) => a.createdAt - b.createdAt),
    [store, activeId],
  );
  const liveIds = exchanges.filter((e) => e.live).map((e) => e.id);
  const viewMode: ViewMode = settings?.view_mode ?? "fusion";
  const docPdf = openDoc?.pdfId ? library.pdfs.find((d) => d.id === openDoc.pdfId) ?? null : null;
  const citationPdf = useMemo(() => (docPdf ? { id: docPdf.id, size: docPdf.size } : null), [docPdf?.id, docPdf?.size]); // eslint-disable-line react-hooks/exhaustive-deps
  const docNote = openDoc?.noteId ? library.notes.find((n) => n.id === openDoc.noteId) ?? null : null;
  const link: ChatLink | null = openDoc
    ? { pdf_id: openDoc.pdfId, note_id: openDoc.pdfId ? null : openDoc.noteId, folder_id: docPdf?.folder_id ?? docNote?.folder_id ?? null }
    : null;
  const visibleChats = openDoc
    ? chats.filter((c) => (openDoc.pdfId ? c.pdf_id === openDoc.pdfId : !!openDoc.noteId && c.note_id === openDoc.noteId))
    : chats.filter((c) => !c.pdf_id && !c.note_id);
  const canSendTo = (p: Provider) => settings?.[p === "claude" ? "claude_backend" : "gemini_backend"] === "cli" || keys[p];

  // ---------- Navigation documents ----------
  const latestChat = (pred: (c: ChatSummary) => boolean) => chats.filter(pred).sort((a, b) => b.updated_at - a.updated_at)[0]?.id ?? null;

  const openPdf = useCallback(
    (id: string, page?: number) => {
      setOpenDoc((d) => ({ pdfId: id, noteId: d?.pdfId === id ? d.noteId : null, focus: "pdf", page, jump: page ? Date.now() : undefined }));
      setActiveId(latestChat((c) => c.pdf_id === id));
      setView("atelier");
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chats],
  );

  const openNote = (note: Note) => {
    setOpenDoc({ pdfId: note.pdf_id, noteId: note.id, focus: "note" });
    setActiveId(latestChat((c) => (note.pdf_id ? c.pdf_id === note.pdf_id : c.note_id === note.id)));
    setView("atelier");
  };

  const openChat = (chat: ChatSummary) => {
    setOpenDoc(chat.pdf_id || chat.note_id ? { pdfId: chat.pdf_id, noteId: chat.note_id, focus: chat.pdf_id ? "pdf" : "note" } : null);
    setActiveId(chat.id);
    setView("atelier");
  };

  const jumpToPage = (page: number) => {
    if (!openDoc?.pdfId) return;
    setOpenDoc({ ...openDoc, focus: "pdf", page, jump: Date.now() });
  };

  // ---------- Actions chat ----------
  const newChat = useCallback(() => {
    setActiveId(null);
    setView("atelier");
    if (settings) setDraftFlags({ caveman: settings.default_caveman, ponytail: settings.default_ponytail, auto_fuse: settings.default_auto_fuse, heavy: false });
  }, [settings]);

  const setFlags = (f: ChatFlags) => {
    if (!activeChat) return setDraftFlags(f);
    setChats((p) => p.map((c) => (c.id === activeChat.id ? { ...c, ...f } : c)));
    api.setChatFlags(activeChat.id, f).catch((e) => toast(errorMessage(e)));
  };

  const saveSettingsPatch = (patch: Partial<Settings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    api
      .saveSettings(next)
      .then(setSettings)
      .catch((e) => toast(errorMessage(e)));
  };

  const setModel = (p: Provider, id: string) => {
    if (!settings) return;
    if (p === "claude") saveSettingsPatch({ claude_model: id });
    else saveSettingsPatch(settings.gemini_backend === "cli" ? { gemini_cli_model: id } : { gemini_model: id });
  };

  const compact = async (focus?: string) => {
    if (!activeId) return toast("Aucune conversation à compacter.", "info");
    setCompacting(true);
    try {
      const r = await api.compactChat(activeId, focus);
      setChats((p) => p.map((c) => (c.id === r.chat.id ? r.chat : c)));
      toast(`${r.compacted} échange(s) compacté(s) — ≈ ${r.saved_tokens.toLocaleString("fr-FR")} tokens en moins par appel.`, "info");
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      setCompacting(false);
    }
  };

  const send = async (text: string, attachments: Attachment[], opts: { noCompress?: boolean; images?: ImageData[] } = {}) => {
    setMobilePane("chat");
    const trimmed = text.trim();
    if (trimmed.startsWith("/compact") && attachments.length === 0) {
      return compact(trimmed.slice("/compact".length).trim() || undefined);
    }
    if (!settings) return;
    if (!canSendTo("claude") && !canSendTo("gemini")) {
      setSettingsOpen(true);
      return toast("Connecte au moins une IA (abonnement ou clé API) dans les Paramètres.", "info");
    }
    if (docPdf && !docPdf.indexed) {
      try {
        const buf = await api.readPdf(docPdf.id);
        const { pages } = await extractPdfPagesFromBytes(new Uint8Array(buf));
        await api.indexPdf(docPdf.id, pages);
        refreshLibrary();
      } catch {
        /* ignore if offline or already indexing */
      }
    }
    const images = opts.images ?? pendingImages.map(({ media_type, data }) => ({ media_type, data }));

    const chatId = activeId ?? uuid();
    const id = uuid();
    const f = flags;
    const ex = newExchange(id, chatId, trimmed, settings, f.auto_fuse);
    if (images.length) ex.input = { ...ex.input, images: images.map((i) => `data:${i.media_type};base64,${i.data}`) };
    setStore((s) => ({ ...s, [id]: ex }));
    setPendingImages([]);
    if (!activeId) {
      const now = Date.now();
      const optimistic: ChatSummary = {
        id: chatId,
        title: trimmed.split("\n")[0].slice(0, 60) || attachments[0]?.name || "Analyse d'image",
        ...f,
        folder_id: link?.folder_id ?? null,
        pdf_id: link?.pdf_id ?? null,
        note_id: link?.note_id ?? null,
        summary: null,
        summary_upto: 0,
        summary_count: 0,
        created_at: now,
        updated_at: now,
      };
      setChats((p) => [optimistic, ...p]);
      setActiveId(chatId);
    } else {
      setChats((p) => {
        const c = p.find((x) => x.id === chatId);
        return c ? [{ ...c, updated_at: Date.now() }, ...p.filter((x) => x.id !== chatId)] : p;
      });
    }

    try {
      const res = await api.sendMessage(chatId, id, text, attachments, images, link, { ...f, no_compress: !!opts.noCompress });
      setStore((s) => (s[id] ? { ...s, [id]: { ...s[id], input: res.input } } : s));
    } catch (e) {
      const msg = errorMessage(e);
      setStore((s) =>
        s[id]
          ? {
              ...s,
              [id]: {
                ...s[id],
                live: false,
                claude: { text: "", status: "error", error: msg },
                gemini: { text: "", status: "error", error: msg },
                fusion: { text: "", status: "idle", error: null },
              },
            }
          : s,
      );
      toast(msg);
    }
  };

  const resendRaw = async (exchangeId: string) => {
    try {
      const raw = await api.getRawInput(exchangeId);
      if (!raw) return toast("Version brute indisponible pour ce message.", "info");
      await send(raw.text, raw.attachments, { noCompress: true, images: [] });
    } catch (e) {
      toast(errorMessage(e));
    }
  };

  const fuse = async (exchangeId: string) => {
    setStore((s) => ({ ...s, [exchangeId]: { ...s[exchangeId], live: true, fusion: { text: "", status: "waiting", error: null } } }));
    try {
      await api.fuseExchange(exchangeId);
    } catch (e) {
      setStore((s) => ({ ...s, [exchangeId]: { ...s[exchangeId], live: false, fusion: { text: "", status: "idle", error: null } } }));
      toast(errorMessage(e));
    }
  };

  const stop = (ids: string[]) => ids.forEach((id) => api.cancelExchange(id).catch(() => {}));

  const deleteChat = async (id: string) => {
    try {
      await api.deleteChat(id);
      setChats((p) => p.filter((c) => c.id !== id));
      setStore((s) => Object.fromEntries(Object.entries(s).filter(([, e]) => e.chatId !== id)));
      if (activeId === id) setActiveId(null);
    } catch (e) {
      toast(errorMessage(e));
    }
  };

  const renameChat = async (id: string, title: string) => {
    setChats((p) => p.map((c) => (c.id === id ? { ...c, title } : c)));
    api.renameChat(id, title).catch((e) => toast(errorMessage(e)));
  };

  // ---------- Actions PDF (sélection, capture) ----------
  const explain = (text: string, page: number) => send(`Explique ce passage du polycopié [p. ${page}] :\n\n> ${text.replace(/\n/g, "\n> ")}`, [], { images: [] });

  const makeCard = async (text: string, page: number) => {
    toast("Création de la flashcard…", "info");
    try {
      const card = await api.cardFromSelection(text, page, openDoc?.pdfId ?? null);
      toast(`Flashcard créée : « ${card.front.slice(0, 70)} »`, "info");
      refreshDue();
    } catch (e) {
      toast(errorMessage(e));
    }
  };

  const addToNote = async (text: string, page: number) => {
    const quote = `\n> ${text.replace(/\n/g, "\n> ")} [p. ${page}]\n`;
    try {
      if (openDoc?.noteId) {
        await api.appendToNote(openDoc.noteId, quote);
      } else if (docPdf) {
        const id = uuid();
        await api.saveNote({ id, folder_id: docPdf.folder_id, pdf_id: docPdf.id, title: `Notes — ${docPdf.title}`, format: "libre", content: `# Notes — ${docPdf.title}\n${quote}` });
        setOpenDoc((d) => (d ? { ...d, noteId: id } : d));
      }
      setNoteNonce((n) => n + 1);
      refreshLibrary();
      toast("Ajouté à ta fiche.", "info");
    } catch (e) {
      toast(errorMessage(e));
    }
  };

  const snip = (img: ImageData, page: number) => {
    setPendingImages((p) => [...p, { ...img, id: uuid(), label: `Capture p. ${page}` }]);
    setPreset({ text: `Analyse cette image (p. ${page}) : `, nonce: Date.now() });
  };

  // ---------- Raccourcis clavier ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const views: Record<string, AppView> = { "1": "library", "2": "atelier", "3": "review", "4": "planning", "5": "dashboard" };
      if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        newChat();
      } else if (e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (views[e.key]) {
        e.preventDefault();
        setView(views[e.key]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat]);

  // ---------- Rendu ----------
  /** Salutation d'accueil : cartes dues, examen proche, séance du jour (une fois par nouvelle conversation). */
  const greetingContext = useMemo<Promise<GreetingContext>>(() => {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const now = new Date();
    const today = iso(now);
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    type Exams = Awaited<ReturnType<typeof api.listExams>>;
    type Sessions = Awaited<ReturnType<typeof api.listPlan>>;
    return Promise.all([api.listExams().catch((): Exams => []), api.listPlan(today, today).catch((): Sessions => [])]).then(([exams, sessions]) => {
      const startOfToday = new Date(today + "T00:00:00").getTime();
      const exam = exams
        .map((e) => ({ title: e.title, days: Math.round((new Date(e.date + "T00:00:00").getTime() - startOfToday) / 86_400_000) }))
        .filter((e) => e.days >= 0 && e.days <= 14)
        .sort((a, b) => a.days - b.days)[0];
      const session = sessions.filter((x) => !x.done && (!x.start || x.start >= hhmm)).sort((a, b) => (a.start ?? "99").localeCompare(b.start ?? "99"))[0];
      return { dueCount: dueRef.current, exam: exam ?? null, session: session ? { title: session.title, start: session.start } : null };
    });
  }, [activeId, openDoc?.pdfId]); // eslint-disable-line react-hooks/exhaustive-deps

  const modelValue = (p: Provider) =>
    !settings ? "" : p === "claude" ? (flags.heavy ? settings.heavy_model : settings.claude_model) : settings.gemini_backend === "cli" ? settings.gemini_cli_model || "défaut du compte" : settings.gemini_model;
  const pickers = (inline: boolean) =>
    settings &&
    (["claude", "gemini"] as Provider[]).map((p) => (
      <ModelPicker
        key={p}
        provider={p}
        value={modelValue(p)}
        models={models[p]}
        hasKey={!!canSendTo(p)}
        loading={modelsLoading[p]}
        onChange={(id) => setModel(p, id)}
        onRefresh={() => loadModels(p)}
        inline={inline}
      />
    ));
  const shortModel = (id: string) => prettyModel(id).replace(/^Claude\s+/i, "").replace(/^Gemini\s+/i, "G ");

  // --- Cours vivant (« Ajouter au cours ») : PDF créé par Claudio, ouvert avec sa discussion ---
  const [course, setCourse] = useState<(CourseStatus & { pdfId: string }) | null>(null);
  const [courseDialog, setCourseDialog] = useState<CourseDialogState | null>(null);
  const [courseBusy, setCourseBusy] = useState(false);
  /** Change à chaque nouvelle version : le lecteur recharge le PDF remplacé. */
  const [courseNonce, setCourseNonce] = useState(0);
  const courseDialogRef = useRef<CourseDialogState | null>(null);
  courseDialogRef.current = courseDialog;
  const loadCourse = useCallback(async (pdfId: string) => {
    try {
      setCourse({ ...(await api.courseStatus(pdfId)), pdfId });
    } catch {
      setCourse(null);
    }
  }, []);
  useEffect(() => {
    if (docPdf?.id) loadCourse(docPdf.id);
    else setCourse(null);
  }, [docPdf?.id, loadCourse]);
  const courseEditable = !!docPdf && course?.pdfId === docPdf.id && course.kind !== "none";

  /** Demande à l'IA où ranger ce contenu ; la fenêtre montre l'aperçu, rien n'est modifié avant « Appliquer ». */
  const proposeToCourse = async (text: string, images: ImageData[], source: "eleve" | "ia") => {
    if (!docPdf) return;
    if (!canSendTo("claude") && !canSendTo("gemini")) {
      setSettingsOpen(true);
      return toast("Connecte au moins une IA (abonnement ou clé API) dans les Paramètres.", "info");
    }
    const title = docPdf.title;
    const pdfId = docPdf.id;
    const started: CourseDialogState = { step: "thinking", title };
    setCourseDialog(started);
    try {
      // Ancien cours : son texte est relu depuis les pages indexées.
      if (course?.kind === "legacy" && !docPdf.indexed) {
        const { pages } = await extractPdfPagesFromBytes(new Uint8Array(await api.readPdf(pdfId)));
        await api.indexPdf(pdfId, pages);
      }
      const proposal = await api.coursePropose(pdfId, text, images, source);
      // Fenêtre fermée pendant la réflexion : on ignore le résultat.
      if (courseDialogRef.current === started) setCourseDialog({ step: "ready", title, proposal });
    } catch (e) {
      if (courseDialogRef.current === started) setCourseDialog({ step: "error", title, message: errorMessage(e) });
    }
    loadCourse(pdfId);
  };

  /** Zone de saisie : texte tapé, documents joints et photos envoyés dans le cours plutôt que dans la discussion. */
  const addToCourseFromComposer = (text: string, attachments: Attachment[]) => {
    const parts = [text.trim(), ...attachments.map((a) => `### Document joint : ${a.name}\n\n${a.content.slice(0, 100_000)}`)].filter(Boolean);
    const images = pendingImages.map(({ media_type, data }) => ({ media_type, data }));
    setPendingImages([]);
    proposeToCourse(parts.join("\n\n"), images, "eleve");
  };

  const afterCourseChange = async (pdfId: string, n: number, undoTo: number | null) => {
    await Promise.all([loadCourse(pdfId), refreshLibrary()]);
    setCourseNonce((x) => x + 1);
    toast(
      undoTo ? `Cours mis à jour (version ${n}).` : `Cours revenu en arrière (version ${n}).`,
      "info",
      undoTo ? { label: "Annuler", run: () => restoreCourseVersion(undoTo, n) } : undefined,
    );
  };

  const applyCourseProposal = async () => {
    if (courseDialog?.step !== "ready" || !docPdf) return;
    const { proposal, title } = courseDialog;
    setCourseDialog({ step: "saving", title, proposal });
    try {
      const n = await applyCourse(docPdf, proposal.base_n, proposal.markdown, proposal.label);
      setCourseDialog(null);
      await afterCourseChange(docPdf.id, n, proposal.base_n);
    } catch (e) {
      setCourseDialog({ step: "error", title, message: errorMessage(e), proposal });
    }
  };

  /** Revenir à une version : elle devient la nouvelle version (l'historique est gardé). */
  async function restoreCourseVersion(n: number, currentN?: number) {
    if (!docPdf || !course || course.pdfId !== docPdf.id) return;
    setCourseBusy(true);
    try {
      const m = await restoreCourse(docPdf, currentN ?? course.n, n);
      await afterCourseChange(docPdf.id, m, null);
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      setCourseBusy(false);
    }
  }

  const composer = (centered: boolean) => (
    <Composer
      key={activeId ?? "new"}
      settings={settings}
      keys={keys}
      flags={flags}
      onFlags={setFlags}
      busy={liveIds.length > 0 || compacting}
      liveIds={liveIds}
      onSend={(t, a) => send(t, a)}
      onStop={stop}
      onError={(m) => toast(m)}
      centered={centered}
      images={pendingImages}
      onRemoveImage={(id) => setPendingImages((p) => p.filter((i) => i.id !== id))}
      onAddImages={(imgs) => setPendingImages((p) => [...p, ...imgs.map(({ image, label }) => ({ ...image, id: uuid(), label }))])}
      preset={preset}
      placeholder={docPdf ? `Pose ta question sur « ${docPdf.title} »…` : undefined}
      onAddToCourse={courseEditable ? addToCourseFromComposer : undefined}
      onAskMissing={courseEditable ? () => send(MISSING_PROMPT, []) : undefined}
      libraryPdfs={library.pdfs}
      onOpenPdf={(id) => openPdf(id)}
      mobile={mobile}
      topBar={
        mobile && settings ? (
          <ModelModeBar
            claude={shortModel(modelValue("claude"))}
            gemini={shortModel(modelValue("gemini"))}
            mode={viewMode}
            onMode={(m) => saveSettingsPatch({ view_mode: m })}
            pickers={pickers(true)}
          />
        ) : undefined
      }
    />
  );

  const chatColumn = (
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <ChatHeader
        chat={activeChat}
        stats={activeId ? stats[activeId] ?? null : null}
        settings={settings}
        viewMode={viewMode}
        onViewMode={(m) => saveSettingsPatch({ view_mode: m })}
        sidebarOpen={sidebarOpen}
        onOpenSidebar={() => setSidebarOpen(true)}
        onCompact={() => compact()}
        compacting={compacting}
        canCompact={exchanges.length > 2 && liveIds.length === 0}
        pickers={pickers(false)}
        mobile={mobile}
        onNew={newChat}
      />
      <CitationContext.Provider value={docPdf ? jumpToPage : null}>
      <CitationPdfContext.Provider value={citationPdf}>
        {exchanges.length === 0 ? (
          mobile ? (
            <>
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto">
                <Hero compact context={greetingContext} />
              </div>
              {composer(true)}
            </>
          ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="my-auto flex w-full flex-col items-center gap-7 pb-6 pt-10">
            <Hero
              context={greetingContext}
              subtitle={
                docPdf
                  ? `Tes questions sur « ${docPdf.title} » s'appuient sur le poly : chaque réponse cite ses pages.`
                  : "Claude et Gemini répondent en parallèle, puis un juge fusionne le meilleur des deux et signale leurs désaccords."
              }
            />
            {composer(true)}
            <HomeShelf
              context={greetingContext}
              pdfs={docPdf ? [] : library.pdfs}
              dueCount={dueCount}
              onAsk={(text) => setPreset({ text, nonce: Date.now() })}
              onOpenPdf={(id) => openPdf(id)}
              onReview={() => setView("review")}
              onPlanning={() => setView("planning")}
            />
          </div>
          <p className="mx-auto max-w-xl shrink-0 px-6 pb-4 text-center text-[10.5px] leading-relaxed text-ink-600">{DISCLAIMER}</p>
          </div>
          )
        ) : (
          <>
            <ChatView chat={activeChat} exchanges={exchanges} mode={viewMode} anyLive={liveIds.length > 0} onFuse={fuse} onCancel={(id) => stop([id])} onResendRaw={resendRaw} onAddToCourse={courseEditable ? (text) => proposeToCourse(text, [], "ia") : undefined} />
            {composer(false)}
          </>
        )}
      </CitationPdfContext.Provider>
      </CitationContext.Provider>
    </main>
  );

  const docPanel = openDoc && (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-b border-white/5 bg-ink-950/60 px-2 py-1.5">
        {openDoc.pdfId && (
          <button
            onClick={() => setOpenDoc({ ...openDoc, focus: "pdf" })}
            className={`relative inline-flex max-w-[45%] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs ${openDoc.focus === "pdf" ? "text-ink-100" : "text-ink-500 hover:text-ink-200"}`}
          >
            {openDoc.focus === "pdf" && <motion.span layoutId="doc-tab" className="absolute inset-0 rounded-lg bg-white/[0.07]" />}
            <FileText size={13} className="relative shrink-0 text-red-300" />
            <span className="relative truncate">{docPdf?.title ?? "PDF"}</span>
          </button>
        )}
        {openDoc.noteId && (
          <button
            onClick={() => setOpenDoc({ ...openDoc, focus: "note" })}
            className={`relative inline-flex max-w-[45%] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs ${openDoc.focus === "note" ? "text-ink-100" : "text-ink-500 hover:text-ink-200"}`}
          >
            {openDoc.focus === "note" && <motion.span layoutId="doc-tab" className="absolute inset-0 rounded-lg bg-white/[0.07]" />}
            <NotebookPen size={13} className="relative shrink-0 text-fusion" />
            <span className="relative truncate">{docNote?.title ?? "Fiche"}</span>
            {generating.has(openDoc.noteId) && <span className="relative h-1.5 w-1.5 animate-pulse-soft rounded-full bg-fusion" />}
          </button>
        )}
        {openDoc.focus === "pdf" && docPdf && course?.pdfId === docPdf.id && (
          <div className="ml-auto">
            <CourseVersionsMenu status={course} busy={courseBusy} onRestore={restoreCourseVersion} />
          </div>
        )}
        {openDoc.focus === "pdf" && docPdf && (
          <button
            onClick={async () => {
              if (isRemote) {
                try {
                  downloadBlob(`${docPdf.title}.pdf`, new Blob([await api.readPdf(docPdf.id)], { type: "application/pdf" }));
                } catch (e) {
                  toast(errorMessage(e));
                }
                return;
              }
              const path = await saveDialog({ defaultPath: `${docPdf.title}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
              if (!path) return;
              try {
                await api.savePdfCopy(docPdf.id, path);
                toast("PDF enregistré.", "info");
              } catch (e) {
                toast(errorMessage(e));
              }
            }}
            className="ml-auto rounded-md p-1.5 text-ink-500 hover:bg-white/5 hover:text-ink-100"
            title="Enregistrer une copie du PDF"
          >
            <Download size={14} />
          </button>
        )}
        <button
          onClick={() => {
            setOpenDoc(null);
            setActiveId(null);
          }}
          className={`${openDoc.focus === "pdf" && docPdf ? "" : "ml-auto "}rounded-md p-1.5 text-ink-500 hover:bg-white/5 hover:text-ink-100`}
          title="Fermer le document"
        >
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {openDoc.focus === "pdf" && docPdf ? (
          <PdfViewer
            key={`${docPdf.id}-${courseNonce}`}
            pdf={docPdf}
            jump={openDoc.page ? { page: openDoc.page, nonce: openDoc.jump ?? 0 } : undefined}
            onIndexed={refreshLibrary}
            onExplain={explain}
            onMakeCard={makeCard}
            onAddToNote={addToNote}
            onSnip={snip}
            onGenerate={() => setGenTarget({ pdf: docPdf })}
            onToast={toast}
          />
        ) : openDoc.noteId ? (
          <NoteEditor
            key={`${openDoc.noteId}-${noteNonce}`}
            noteId={openDoc.noteId}
            generating={generating.has(openDoc.noteId)}
            onSaved={refreshLibrary}
            onCitation={openDoc.pdfId ? jumpToPage : undefined}
            onMakeCards={(note) => setGenTarget({ note })}
            onToast={toast}
            onPdfCreated={(pdf, note) => {
              refreshLibrary().then(() => setOpenDoc({ pdfId: pdf.id, noteId: note.id, focus: "pdf" }));
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-ink-500">Document introuvable.</div>
        )}
      </div>
    </div>
  );

  return (
    <PomodoroProvider settings={settings}>
    <PreviewContext.Provider value={setArtifact}>
    <div className={`relative flex h-full min-h-0 w-full overflow-hidden ${mobile ? "flex-col" : ""}`}>
      <div className="ambient">
        <span />
        <span />
        <span />
      </div>

      {!mobile && <Rail view={view} onView={setView} onSettings={() => setSettingsOpen(true)} dueCount={dueCount} />}

      {/*
        Changement de vue : animation d'entrée seulement. L'ancien AnimatePresence « wait » pouvait rester
        bloqué si l'on changeait de vue pendant la sortie → écran vide avec seulement la barre latérale.
        Pas de `filter` non plus : il crée un bloc conteneur qui décale les éléments en position fixe.
      */}
      <div className="relative z-10 flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Toujours montée (cachée ailleurs) : un enregistrement de cours continue pendant qu'on navigue. */}
        <div className={view === "library" ? "flex h-full min-h-0 min-w-0 flex-1 overflow-hidden" : "hidden"}>
          <ErrorBoundary label={VIEW_LABEL.library} resetKey="library">
            <LibraryView
              library={library}
              chats={chats}
              onRefresh={refreshLibrary}
              onOpenPdf={(id) => openPdf(id)}
              onOpenNote={openNote}
              onOpenChat={openChat}
              onGenerate={(req) => setGenTarget(req)}
              onToast={toast}
              onRecordingChange={setRecordingActive}
            />
          </ErrorBoundary>
        </div>
        <ErrorBoundary label={VIEW_LABEL[view]} resetKey={view}>
          <motion.div
            key={view}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className={`h-full min-h-0 min-w-0 flex-1 overflow-hidden ${view === "library" ? "hidden" : "flex"}`}
          >
            {view === "atelier" && !mobile && (
              <>
                {sidebarOpen && (
                  <Sidebar
                    title={openDoc ? "Discussions du document" : undefined}
                    chats={visibleChats}
                    activeId={activeId}
                    onSelect={setActiveId}
                    onNew={newChat}
                    onRename={renameChat}
                    onDelete={deleteChat}
                    onCollapse={() => setSidebarOpen(false)}
                  />
                )}
                <PanelGroup direction="horizontal" autoSaveId="claudio-atelier" className="min-h-0 min-w-0 flex-1">
                  {docPanel && (
                    <>
                      <Panel id="doc" order={1} defaultSize={52} minSize={25} className="min-h-0 min-w-0 overflow-hidden">
                        <ErrorBoundary label="Document" resetKey={`${openDoc?.pdfId}-${openDoc?.noteId}-${openDoc?.focus}`} compact>
                          {docPanel}
                        </ErrorBoundary>
                      </Panel>
                      <PanelResizeHandle className="group relative w-1.5 bg-transparent">
                        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/5 transition group-hover:w-0.5 group-hover:bg-claude group-data-[resize-handle-state=drag]:bg-claude" />
                      </PanelResizeHandle>
                    </>
                  )}
                  <Panel id="chat" order={2} minSize={28} className="min-h-0 min-w-0 overflow-hidden">
                    <ErrorBoundary label="Conversation" resetKey={activeId} compact>
                      {chatColumn}
                    </ErrorBoundary>
                  </Panel>
                </PanelGroup>
              </>
            )}

            {/* Téléphone : document OU discussion (onglets), conversations dans un tiroir. */}
            {view === "atelier" && mobile && (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {docPanel && (
                  <div className="flex shrink-0 gap-1 border-b border-white/5 bg-ink-950/60 p-1.5">
                    {(
                      [
                        ["doc", openDoc?.focus === "note" ? "Fiche" : "Document"],
                        ["chat", "Discussion"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        onClick={() => setMobilePane(id)}
                        className={`relative flex-1 rounded-lg py-2 text-sm ${mobilePane === id ? "text-ink-100" : "text-ink-500"}`}
                      >
                        {mobilePane === id && <motion.span layoutId="mobile-pane" className="absolute inset-0 rounded-lg bg-white/[0.08]" />}
                        <span className="relative">{label}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="min-h-0 flex-1 overflow-hidden">
                  {docPanel && mobilePane === "doc" ? (
                    <ErrorBoundary label="Document" resetKey={`${openDoc?.pdfId}-${openDoc?.noteId}-${openDoc?.focus}`} compact>
                      {docPanel}
                    </ErrorBoundary>
                  ) : (
                    <ErrorBoundary label="Conversation" resetKey={activeId} compact>
                      {chatColumn}
                    </ErrorBoundary>
                  )}
                </div>
                <AnimatePresence>
                  {sidebarOpen && (
                    <motion.div key="drawer" className="fixed inset-0 z-40 flex" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                      <motion.div
                        initial={{ x: "-100%" }}
                        animate={{ x: 0 }}
                        exit={{ x: "-100%" }}
                        transition={{ type: "spring", stiffness: 320, damping: 32 }}
                        className="safe-area h-full w-[86vw] max-w-[340px] bg-ink-950 shadow-2xl [&>aside]:w-full"
                      >
                        <Sidebar
                          title={openDoc ? "Discussions du document" : undefined}
                          chats={visibleChats}
                          activeId={activeId}
                          onSelect={(id) => {
                            setActiveId(id);
                            setMobilePane("chat");
                            setSidebarOpen(false);
                          }}
                          onNew={() => {
                            newChat();
                            setMobilePane("chat");
                            setSidebarOpen(false);
                          }}
                          onRename={renameChat}
                          onDelete={deleteChat}
                          onCollapse={() => setSidebarOpen(false)}
                          onSettings={() => {
                            setSidebarOpen(false);
                            setSettingsOpen(true);
                          }}
                        />
                      </motion.div>
                      <button className="flex-1 bg-black/50" aria-label="Fermer" onClick={() => setSidebarOpen(false)} />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}

            {view === "review" && (
              <ReviewView
                folders={library.folders}
                openQuiz={openQuiz}
                openExercises={openExercises}
                onOpenPage={(pdfId, page) => openPdf(pdfId, page)}
                onToast={toast}
                onDueChanged={refreshDue}
              />
            )}

            {view === "planning" && <PlanningView folders={library.folders} onToast={toast} />}

            {view === "dashboard" && <DashboardView settings={settings} onReview={() => setView("review")} onToast={toast} />}
          </motion.div>
        </ErrorBoundary>
      </div>

      {mobile && !keyboardOpen && <Rail mobile view={view} onView={setView} onSettings={() => setSettingsOpen(true)} dueCount={dueCount} />}

      <AnimatePresence>
        {courseDialog && <CourseChangesDialog key="course" state={courseDialog} onApply={applyCourseProposal} onClose={() => setCourseDialog(null)} />}
      </AnimatePresence>

      <AnimatePresence>
        {settings && !settings.onboarded && !isRemote && (
          <Onboarding
            key="onboarding"
            onDone={(ready) =>
              saveSettingsPatch({
                onboarded: true,
                // Une IA non connectée par abonnement reste en mode abonnement si sa CLI est là, sinon bascule sur la clé API.
                claude_backend: ready.claude ? "cli" : keys.claude ? "api" : settings.claude_backend,
                gemini_backend: ready.gemini ? "cli" : keys.gemini ? "api" : settings.gemini_backend,
              })
            }
            onUseKeys={() => {
              saveSettingsPatch({ onboarded: true, claude_backend: "api", gemini_backend: "api" });
              setSettingsOpen(true);
            }}
          />
        )}
        {settingsOpen && settings && (
          <SettingsModal
            key="settings"
            settings={settings}
            keys={keys}
            onClose={() => setSettingsOpen(false)}
            onSaved={setSettings}
            onKeysChanged={refreshKeys}
          />
        )}
        {genTarget && (
          <GenerateDialog
            key="gen"
            target={genTarget}
            onClose={() => setGenTarget(null)}
            onNoteStarted={(noteId, pdfId) => {
              setGenerating((g) => new Set(g).add(noteId));
              refreshLibrary();
              setOpenDoc({ pdfId, noteId, focus: "note" });
              setView("atelier");
            }}
            onCardsCreated={(cards: Card[]) => {
              toast(`${cards.length} flashcards créées. Elles t'attendent dans Révision.`, "info");
              refreshDue();
            }}
            onQuizCreated={(quiz) => {
              setOpenQuiz({ quiz, nonce: Date.now() });
              setView("review");
            }}
            onExercisesCreated={(set) => {
              setOpenExercises({ set, nonce: Date.now() });
              setView("review");
            }}
            onToast={toast}
          />
        )}
      </AnimatePresence>

      {mobile && <DisclaimerOnce />}
      {recordingActive && view !== "library" && (
        <button
          onClick={() => setView("library")}
          className={`fixed z-40 inline-flex min-h-9 items-center gap-2 rounded-full border border-red-400/30 bg-ink-900/95 px-3 text-xs text-ink-100 shadow-lg backdrop-blur focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-claude ${
            mobile ? "left-3 top-[calc(env(safe-area-inset-top)+4rem)]" : "bottom-5 right-6"
          }`}
        >
          <span className="h-2 w-2 animate-pulse-soft rounded-full bg-red-400 motion-reduce:animate-none" aria-hidden />
          Enregistrement en cours
        </button>
      )}
      {view !== "planning" && !keyboardOpen && <PomodoroPill mobile={mobile} onOpen={() => setView("planning")} />}
      {!isRemote && <UpdateBanner onToast={toast} />}

      <AnimatePresence>
        {artifact && <ArtifactPanel key="artifact" artifact={artifact} onClose={() => setArtifact(null)} onToast={toast} />}
      </AnimatePresence>

      <div className={`pointer-events-none fixed z-[60] flex flex-col gap-2 ${mobile ? "inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)]" : "bottom-24 right-6 w-[380px]"}`}>
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, x: 40, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40, scale: 0.95 }}
              transition={{ type: "spring", stiffness: 320, damping: 26 }}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-xl shadow-black/40 backdrop-blur-xl ${
                t.kind === "error" ? "border-red-500/30 bg-[#2a1716]/90 text-red-100" : "border-white/10 bg-ink-800/90 text-ink-100"
              }`}
            >
              {t.kind === "error" ? <AlertTriangle size={16} className="mt-0.5 shrink-0 text-red-300" /> : <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-saver" />}
              <span className="flex-1 break-words">{t.text}</span>
              {t.action && (
                <button
                  onClick={() => {
                    setToasts((x) => x.filter((y) => y.id !== t.id));
                    t.action?.run();
                  }}
                  className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium text-claude hover:bg-white/5"
                >
                  {t.action.label}
                </button>
              )}
              <button onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} className="text-ink-400 hover:text-ink-100">
                <X size={14} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
    </PreviewContext.Provider>
    </PomodoroProvider>
  );
}
