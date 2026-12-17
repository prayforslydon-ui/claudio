export type Provider = "claude" | "gemini";
export type Source = "claude" | "gemini" | "fusion";
export type ViewMode = "fusion" | "split" | "stack";
export type Backend = "api" | "cli";
export type AppView = "library" | "atelier" | "review" | "planning" | "dashboard";

export interface Price {
  prefix: string;
  input: number;
  output: number;
  cache_read_factor: number;
  cache_write_factor: number;
}

export interface Settings {
  onboarded: boolean;
  claude_backend: Backend;
  gemini_backend: Backend;
  claude_cli_path: string;
  gemini_cli_path: string;
  gemini_cli_model: string;
  heavy_model: string;
  claude_model: string;
  gemini_model: string;
  synthesizer: Provider;
  fusion_prompt: string;
  system_prompt: string;
  max_tokens: number;
  view_mode: ViewMode;
  default_auto_fuse: boolean;
  default_caveman: boolean;
  default_ponytail: boolean;
  utility_provider: Provider;
  utility_model: string;
  fusion_routing: "main" | "light" | "auto";
  auto_title: boolean;
  compress_inputs: boolean;
  offcontext_enabled: boolean;
  prompt_cache: boolean;
  gemini_explicit_cache: boolean;
  gemini_cache_min_tokens: number;
  auto_compact: boolean;
  auto_compact_tokens: number;
  prices: Price[];
  currency: "USD" | "EUR";
  usd_to_eur: number;
  lan_enabled: boolean;
  lan_port: number;
  lan_token: string;
  notifications_enabled: boolean;
  pomodoro_work: number;
  pomodoro_short_break: number;
  pomodoro_long_break: number;
  pomodoro_cycles: number;
  /** Moteur de dictée : « small » (précis) ou « base » (rapide). */
  transcribe_model: "small" | "base";
}

export interface ChatFlags {
  caveman: boolean;
  ponytail: boolean;
  auto_fuse: boolean;
  heavy: boolean;
}

export interface ChatLink {
  folder_id?: string | null;
  pdf_id?: string | null;
  note_id?: string | null;
}

export interface ChatSummary extends ChatFlags {
  id: string;
  title: string;
  folder_id: string | null;
  pdf_id: string | null;
  note_id: string | null;
  summary: string | null;
  summary_upto: number;
  summary_count: number;
  created_at: number;
  updated_at: number;
}

export interface CompressionInfo {
  kind: string;
  label: string;
  original_chars: number;
  compressed_chars: number;
  saved_pct: number;
}

export interface AttachmentInfo {
  name: string;
  chars: number;
  offcontext: boolean;
  compression: CompressionInfo | null;
}

export interface InputInfo {
  attachments: AttachmentInfo[];
  text_compression: CompressionInfo | null;
  has_raw: boolean;
  images?: string[];
}

export interface ExchangeRecord {
  id: string;
  chat_id: string;
  prompt: string;
  input: InputInfo;
  claude_model: string;
  gemini_model: string;
  synthesizer: string;
  claude_text: string;
  claude_error: string | null;
  gemini_text: string;
  gemini_error: string | null;
  fusion_text: string;
  fusion_error: string | null;
  created_at: number;
}

export type SourceStatus = "idle" | "waiting" | "streaming" | "done" | "error";

export interface SourceState {
  text: string;
  status: SourceStatus;
  error: string | null;
}

export interface Exchange {
  id: string;
  chatId: string;
  prompt: string;
  input: InputInfo;
  claudeModel: string;
  geminiModel: string;
  synthesizer: string;
  claude: SourceState;
  gemini: SourceState;
  fusion: SourceState;
  createdAt: number;
  live: boolean;
  statusMessage: string | null;
}

export interface ChatStats {
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  cost_usd: number;
  calls: number;
  saved_cache_tokens: number;
  saved_cache_usd: number;
  saved_rtk_tokens: number;
  saved_fts_tokens: number;
  saved_compact_tokens: number;
  saved_other_usd: number;
}

export interface ModelInfo {
  id: string;
  display_name: string;
}

export interface KeyStatus {
  claude: boolean;
  gemini: boolean;
}

export interface TestResult {
  ok: boolean;
  message: string;
  models: string[];
}

export interface Attachment {
  name: string;
  content: string;
}

export interface CompactResult {
  chat: ChatSummary;
  compacted: number;
  saved_tokens: number;
}

export interface ImageData {
  media_type: string;
  data: string;
}

/** Image en attente dans la barre de saisie (capture de zone d'un PDF). */
export interface PendingImage extends ImageData {
  id: string;
  label: string;
}

export interface CliInfo {
  found: boolean;
  path: string | null;
  version: string | null;
}

export interface CliStatus {
  claude: CliInfo;
  gemini: CliInfo;
}

export interface Folder {
  id: string;
  parent_id: string | null;
  name: string;
  kind: "annee" | "ue" | "chapitre" | "folder" | string;
  position: number;
}

/** Cours vivant : versions du texte d'un cours créé par Claudio. */
export interface CourseVersion {
  n: number;
  label: string;
  created_at: number;
}

export interface CourseStatus {
  /** « course » : versions disponibles ; « legacy » : ancien cours Claudio ; « none » : PDF importé (non modifiable). */
  kind: "course" | "legacy" | "none";
  n: number;
  versions: CourseVersion[];
}

export interface CourseChange {
  kind: "insert" | "replace";
  before: string | null;
  after: string;
  context: string | null;
}

export interface CourseProposal {
  base_n: number;
  markdown: string;
  changes: CourseChange[];
  label: string;
}

export interface PdfDoc {
  id: string;
  folder_id: string | null;
  title: string;
  file_name: string;
  size: number;
  pages: number;
  indexed: boolean;
  created_at: number;
}

export interface Note {
  id: string;
  folder_id: string | null;
  pdf_id: string | null;
  title: string;
  format: string;
  content: string;
  created_at: number;
  updated_at: number;
}

export interface Library {
  folders: Folder[];
  pdfs: PdfDoc[];
  notes: Note[];
}

export interface PdfHit {
  page: number;
  text: string;
}

/** Document ouvert dans l'Atelier : un PDF, une fiche, ou les deux (fiche générée depuis un PDF). */
export interface OpenDoc {
  pdfId: string | null;
  noteId: string | null;
  focus: "pdf" | "note";
  page?: number;
  /** Incrémenté pour forcer un saut de page même vers la même page. */
  jump?: number;
}

export interface Card {
  id: string;
  folder_id: string | null;
  pdf_id: string | null;
  note_id: string | null;
  kind: "qa" | "cloze";
  front: string;
  back: string;
  page: number | null;
  state: number;
  due: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_review: number | null;
  created_at: number;
  intervals: [number, number, number, number];
}

export interface CardFilter {
  folder_id?: string | null;
  pdf_id?: string | null;
  note_id?: string | null;
}

export interface QuizOption {
  label: string;
  text: string;
  correct: boolean;
  explanation?: string;
  page?: number | null;
}

export interface QuizQuestion {
  context?: string;
  stem: string;
  options: QuizOption[];
  explanation?: string;
  /** Notion de cours à retenir (corrigé complet). */
  key_point?: string;
}

export interface QuizData {
  title?: string;
  intro?: string;
  questions: QuizQuestion[];
}

export interface Quiz {
  id: string;
  folder_id: string | null;
  pdf_id: string | null;
  kind: "qcm" | "cas";
  title: string;
  data: QuizData;
  created_at: number;
  attempts: number;
  avg_score: number | null;
}

export interface MissedQuestion {
  quiz_id: string;
  quiz_title: string;
  question_index: number;
  question: QuizQuestion;
  intro: string;
  last_answer: string[];
  score: number;
}

export interface SubjectStat {
  folder_id: string;
  name: string;
  cards: number;
  due: number;
  mastered: number;
  quiz_answers: number;
  quiz_avg: number | null;
}

export interface Dashboard {
  cards_total: number;
  cards_due: number;
  cards_new: number;
  cards_mastered: number;
  reviews_today: number;
  reviews_by_day: [number, number][];
  retention_30d: number | null;
  streak_days: number;
  quiz_answers: number;
  quiz_avg: number | null;
  missed: number;
  pdfs: number;
  notes: number;
  subjects: SubjectStat[];
  usage: ChatStats;
}

export interface GenSource {
  pdf_id?: string | null;
  note_id?: string | null;
  text?: string | null;
  page_from?: number | null;
  page_to?: number | null;
  heavy?: boolean;
}

// ---------- Exercices interactifs ----------

export interface ExerciseContext {
  /** "avec" | "sans" */
  with_course: "avec" | "sans";
  /** Durée imposée (minutes), 0 = libre. */
  minutes: number | null;
  stage: "premiere" | "revision" | "finale";
  goal?: string | null;
}

export interface ExerciseItem {
  level: number;
  kind?: string;
  title?: string;
  statement: string;
  points?: number;
  suggested_minutes?: number;
  hints?: string[];
  solution?: string;
  rubric?: string;
  pages?: number[];
}

export interface ExerciseAnswer {
  text: string;
  images: ImageData[];
}

export interface ExerciseSet {
  id: string;
  folder_id: string | null;
  pdf_id: string | null;
  note_id: string | null;
  title: string;
  context: Partial<ExerciseContext>;
  data: { title?: string; exercises: ExerciseItem[] };
  answers: ExerciseAnswer[] | null;
  correction: string | null;
  score: number | null;
  created_at: number;
  corrected_at: number | null;
}

// ---------- Surlignage PDF ----------

export type HighlightCategory = "definition" | "formule" | "piege" | "cle";

export interface Highlight {
  id: string;
  pdf_id: string;
  page: number;
  quote: string;
  category: HighlightCategory;
  note: string | null;
  source: "ia" | "user";
  created_at: number;
}

// ---------- Téléphone (serveur Wi-Fi local) ----------

export interface LanInfo {
  enabled: boolean;
  running: boolean;
  port: number;
  ip: string | null;
  /** Lien du QR code : http://IP:PORT/?t=JETON */
  url: string | null;
  clients: number;
  error: string | null;
}

// ---------- Planning, Pomodoro ----------

export interface Exam {
  id: string;
  title: string;
  folder_id: string | null;
  /** AAAA-MM-JJ */
  date: string;
  /** 1 à 3 */
  importance: number;
  notes: string | null;
  created_at: number;
}

export type SessionKind = "cours" | "fiche" | "flashcards" | "qcm" | "exercices" | "annales" | "revision";

export interface PlanSession {
  id: string;
  exam_id: string | null;
  folder_id: string | null;
  date: string;
  start: string | null;
  minutes: number;
  title: string;
  kind: SessionKind;
  details: string | null;
  done: boolean;
  source: "ia" | "user";
  created_at: number;
}

export interface PlanOptions {
  today: string;
  minutes_per_day: number;
  /** 0 = lundi … 6 = dimanche */
  days_off: number[];
  preferred_start: string | null;
  notes: string | null;
}

export interface PomodoroStats {
  today_minutes: number;
  today_count: number;
  week_minutes: number;
  streak_days: number;
  by_day: [string, number][];
}

/** Transcription d'un cours oral, gardée sur le PC jusqu'à la création du cours. */
export interface Recording {
  id: string;
  created_at: number;
  title: string | null;
  transcript: string;
  status: "recording" | "done";
  last_seq: number;
}
