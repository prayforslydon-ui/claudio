import { invoke } from "./bridge";
import type {
  CourseProposal,
  CourseStatus,
  Card,
  CardFilter,
  ChatLink,
  CliStatus,
  Dashboard,
  Folder,
  GenSource,
  ImageData,
  Recording,
  Library,
  MissedQuestion,
  Note,
  PdfDoc,
  PdfHit,
  Quiz,
  Attachment,
  ChatFlags,
  ChatStats,
  ChatSummary,
  CompactResult,
  ExchangeRecord,
  InputInfo,
  KeyStatus,
  ModelInfo,
  Provider,
  Settings,
  TestResult,
  ExerciseAnswer,
  ExerciseContext,
  ExerciseSet,
  Highlight,
  HighlightCategory,
  LanInfo,
  Exam,
  PlanOptions,
  PlanSession,
  PomodoroStats,
} from "./types";

// Les noms d'arguments de premier niveau sont en camelCase côté JS (Tauri les convertit en snake_case).
export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  defaultFusionPrompt: () => invoke<string>("default_fusion_prompt"),

  keyStatus: () => invoke<KeyStatus>("key_status"),
  saveApiKey: (provider: Provider, key: string) => invoke<void>("save_api_key", { provider, key }),
  deleteApiKey: (provider: Provider) => invoke<void>("delete_api_key", { provider }),
  testApiKey: (provider: Provider, key?: string) => invoke<TestResult>("test_api_key", { provider, key: key || null }),
  listModels: (provider: Provider) => invoke<ModelInfo[]>("list_models", { provider }),

  listChats: () => invoke<ChatSummary[]>("list_chats"),
  getExchanges: (chatId: string) => invoke<ExchangeRecord[]>("get_exchanges", { chatId }),
  renameChat: (chatId: string, title: string) => invoke<void>("rename_chat", { chatId, title }),
  deleteChat: (chatId: string) => invoke<void>("delete_chat", { chatId }),
  setChatFlags: (chatId: string, flags: ChatFlags) => invoke<void>("set_chat_flags", { chatId, flags }),
  getChatStats: (chatId: string) => invoke<ChatStats>("get_chat_stats", { chatId }),

  sendMessage: (
    chatId: string,
    exchangeId: string,
    text: string,
    attachments: Attachment[],
    images: ImageData[],
    link: ChatLink | null,
    options: ChatFlags & { no_compress?: boolean },
  ) => invoke<{ input: InputInfo }>("send_message", { chatId, exchangeId, text, attachments, images, link, options }),
  getRawInput: (exchangeId: string) =>
    invoke<{ text: string; attachments: Attachment[] } | null>("get_raw_input", { exchangeId }),
  fuseExchange: (exchangeId: string) => invoke<void>("fuse_exchange", { exchangeId }),
  cancelExchange: (exchangeId: string) => invoke<void>("cancel_exchange", { exchangeId }),
  compactChat: (chatId: string, focus?: string) => invoke<CompactResult>("compact_chat", { chatId, focus: focus || null }),

  // --- Connexion par abonnement ---
  cliStatus: () => invoke<CliStatus>("cli_status"),
  openCliLogin: (provider: Provider) => invoke<void>("open_cli_login", { provider }),
  testCli: (provider: Provider) => invoke<string>("test_cli", { provider }),
  installCli: (provider: Provider) => invoke<string>("install_cli", { provider }),

  // --- Bibliothèque ---
  getLibrary: () => invoke<Library>("get_library"),
  createFolder: (parentId: string | null, name: string, kind: Folder["kind"]) =>
    invoke<string>("create_folder", { parentId, name, kind }),
  renameFolder: (folderId: string, name: string) => invoke<void>("rename_folder", { folderId, name }),
  moveFolder: (folderId: string, parentId: string | null) => invoke<void>("move_folder", { folderId, parentId }),
  deleteFolder: (folderId: string) => invoke<void>("delete_folder", { folderId }),
  importPdfPaths: (paths: string[], folderId: string | null) => invoke<PdfDoc[]>("import_pdf_paths", { paths, folderId }),
  importPdfBytes: (name: string, bytes: Uint8Array, folderId: string | null) =>
    invoke<PdfDoc>("import_pdf_bytes", bytes, {
      headers: { "x-file-name": encodeURIComponent(name), "x-folder-id": encodeURIComponent(folderId ?? "") },
    }),
  readPdf: (pdfId: string) => invoke<ArrayBuffer>("read_pdf", { pdfId }),
  indexPdf: (pdfId: string, pages: string[]) => invoke<number>("index_pdf", { pdfId, pages }),
  searchPdf: (pdfId: string, query: string) => invoke<PdfHit[]>("search_pdf", { pdfId, query }),
  updatePdf: (pdfId: string, patch: { title?: string; folderId?: string | null; moveFolder?: boolean }) =>
    invoke<void>("update_pdf", { pdfId, title: patch.title ?? null, folderId: patch.folderId ?? null, moveFolder: !!patch.moveFolder }),
  deletePdf: (pdfId: string) => invoke<void>("delete_pdf", { pdfId }),
  getNote: (noteId: string) => invoke<Note | null>("get_note", { noteId }),
  saveNote: (note: { id: string; folder_id: string | null; pdf_id: string | null; title: string; format?: string; content: string }) =>
    invoke<Note>("save_note", { note }),
  deleteNote: (noteId: string) => invoke<void>("delete_note", { noteId }),
  appendToNote: (noteId: string, text: string) => invoke<Note>("append_to_note", { noteId, text }),
  writeTextFile: (path: string, content: string) => invoke<void>("write_text_file", { path, content }),
  savePdfCopy: (pdfId: string, path: string) => invoke<void>("save_pdf_copy", { pdfId, path }),

  // Téléphone (PC uniquement)
  lanStatus: () => invoke<LanInfo>("lan_status"),
  lanSet: (enabled: boolean, port?: number) => invoke<LanInfo>("lan_set", { enabled, port: port ?? null }),
  lanNewToken: () => invoke<LanInfo>("lan_new_token"),

  // Planning et Pomodoro
  generatePlan: (options: PlanOptions) => invoke<{ sessions: PlanSession[]; advice: string | null }>("generate_plan", { options }),
  listExams: () => invoke<Exam[]>("list_exams_cmd"),
  saveExam: (exam: Partial<Exam> & { title: string; date: string }) =>
    invoke<Exam>("save_exam", { exam: { id: "", folder_id: null, importance: 2, notes: null, created_at: 0, ...exam } }),
  deleteExam: (examId: string) => invoke<void>("delete_exam", { examId }),
  listPlan: (from: string, to: string) => invoke<PlanSession[]>("list_plan", { from, to }),
  saveSession: (session: Partial<PlanSession> & { date: string; minutes: number; title: string; kind: PlanSession["kind"] }) =>
    invoke<PlanSession>("save_session", {
      session: { id: "", exam_id: null, folder_id: null, start: null, details: null, done: false, source: "user", created_at: 0, ...session },
    }),
  setSessionDone: (sessionId: string, done: boolean) => invoke<void>("set_session_done", { sessionId, done }),
  deleteSession: (sessionId: string) => invoke<void>("delete_session", { sessionId }),
  logPomodoro: (day: string, minutes: number, label: string | null, folderId: string | null, sessionId: string | null) =>
    invoke<PomodoroStats>("log_pomodoro", { day, minutes, label, folderId, sessionId }),
  pomodoroStats: (day: string) => invoke<PomodoroStats>("get_pomodoro_stats", { day }),

  // Surlignage PDF
  listHighlights: (pdfId: string) => invoke<Highlight[]>("list_highlights", { pdfId }),
  addHighlight: (pdfId: string, page: number, quote: string, category: HighlightCategory, note?: string | null) =>
    invoke<Highlight>("add_highlight", { pdfId, page, quote, category, note: note ?? null }),
  deleteHighlight: (highlightId: string) => invoke<void>("delete_highlight", { highlightId }),
  clearAiHighlights: (pdfId: string, pageFrom: number | null, pageTo: number | null) =>
    invoke<number>("clear_ai_highlights", { pdfId, pageFrom, pageTo }),
  aiHighlightPdf: (pdfId: string, pageFrom: number, pageTo: number) => invoke<Highlight[]>("ai_highlight_pdf", { pdfId, pageFrom, pageTo }),

  // Exercices interactifs
  generateExercises: (source: GenSource, count: number, context: ExerciseContext) =>
    invoke<ExerciseSet>("generate_exercises", { source, count, context }),
  listExerciseSets: () => invoke<ExerciseSet[]>("list_exercise_sets"),
  getExerciseSet: (setId: string) => invoke<ExerciseSet | null>("get_exercise_set", { setId }),
  deleteExerciseSet: (setId: string) => invoke<void>("delete_exercise_set", { setId }),
  saveExerciseAnswers: (setId: string, answers: ExerciseAnswer[]) => invoke<void>("save_exercise_answers", { setId, answers }),
  resetExerciseSet: (setId: string) => invoke<void>("reset_exercise_set", { setId }),
  correctExercises: (setId: string, answers: ExerciseAnswer[]) => invoke<void>("correct_exercises", { setId, answers }),

  // --- Révision ---
  listCards: (filter?: CardFilter) => invoke<Card[]>("list_cards_cmd", { filter: filter ?? null }),
  dueCards: (filter?: CardFilter) => invoke<Card[]>("due_cards", { filter: filter ?? null }),
  reviewCard: (cardId: string, rating: 1 | 2 | 3 | 4) => invoke<Card>("review_card_cmd", { cardId, rating }),
  addCard: (card: { kind: string; front: string; back: string; page?: number | null }, link: CardFilter) =>
    invoke<Card>("add_card", { card, folderId: link.folder_id ?? null, pdfId: link.pdf_id ?? null, noteId: link.note_id ?? null }),
  updateCard: (cardId: string, front: string, back: string) => invoke<Card>("update_card", { cardId, front, back }),
  deleteCard: (cardId: string) => invoke<void>("delete_card", { cardId }),
  exportAnki: (filter: CardFilter | null, path: string) => invoke<number>("export_anki", { filter, path }),
  listQuizzes: () => invoke<Quiz[]>("list_quizzes_cmd"),
  deleteQuiz: (quizId: string) => invoke<void>("delete_quiz", { quizId }),
  recordQuizAnswer: (quizId: string, questionIndex: number, answer: string[], score: number) =>
    invoke<void>("record_quiz_answer", { quizId, questionIndex, answer, score }),
  missedQuestions: () => invoke<MissedQuestion[]>("missed_questions_cmd"),
  dashboard: () => invoke<Dashboard>("get_dashboard"),
  generateFlashcards: (source: GenSource, count?: number) => invoke<Card[]>("generate_flashcards", { source, count: count ?? null }),
  cardFromSelection: (text: string, page: number | null, pdfId: string | null) =>
    invoke<Card>("card_from_selection", { text, page, pdfId }),
  generateQuiz: (source: GenSource, kind: "qcm" | "cas", count?: number) =>
    invoke<Quiz>("generate_quiz", { source, kind, count: count ?? null }),
  generateNote: (noteId: string, source: GenSource, format: string, title: string) =>
    invoke<void>("generate_note", { noteId, source, format, title }),
  /** Photos de cours manuscrit (dans l'ordre de prise) → chapitre détecté + cours réécrit en Markdown. */
  photosToCourse: (images: ImageData[], chapters: string[]) =>
    invoke<{ chapter: string; title?: string; markdown: string }>("photos_to_course", { images, chapters }),
  // Cours vivants (« Ajouter au cours »)
  courseStatus: (pdfId: string) => invoke<CourseStatus>("course_status", { pdfId }),
  courseVersion: (pdfId: string, n: number) => invoke<string>("course_version", { pdfId, n }),
  courseInit: (pdfId: string, markdown: string, label: string) => invoke<number>("course_init", { pdfId, markdown, label }),
  /** source : « eleve » (ses photos, textes, documents) ou « ia » (réponse de la discussion, encadrée « AJOUT IA »). */
  coursePropose: (pdfId: string, text: string, images: ImageData[], source: "eleve" | "ia") =>
    invoke<CourseProposal>("course_propose", { pdfId, text, images, source }),
  courseApply: (pdfId: string, baseN: number, markdown: string, label: string, pdf: string) =>
    invoke<number>("course_apply", { pdfId, baseN, markdown, label, pdf }),
  // Enregistreur de cours (dictée Whisper locale sur le PC)
  transcribeModelStatus: () => invoke<{ small: boolean; base: boolean; active: "small" | "base" }>("transcribe_model_status"),
  transcribeModelDownload: (name: "small" | "base") => invoke<void>("transcribe_model_download", { name }),
  recordingStart: (id: string) => invoke<void>("recording_start", { id }),
  recordingChunk: (id: string, seq: number, pcm: string) => invoke<{ text: string; behind: number }>("recording_chunk", { id, seq, pcm }),
  recordingFinish: (id: string) => invoke<void>("recording_finish", { id }),
  recordingGet: (id: string) => invoke<Recording | null>("recording_get", { id }),
  recordingList: () => invoke<Recording[]>("recording_list"),
  recordingUpdate: (id: string, transcript: string) => invoke<void>("recording_update", { id, transcript }),
  recordingDelete: (id: string) => invoke<void>("recording_delete", { id }),
  lectureToCourse: (id: string, transcript: string, chapters: string[]) =>
    invoke<{ chapter: string; title?: string; markdown: string }>("lecture_to_course", { id, transcript, chapters }),
};

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}
