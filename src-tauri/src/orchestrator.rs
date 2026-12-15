//! Cœur de Claudio : préparation de l'entrée (compression, hors-contexte), appels parallèles
//! en streaming, cache, fusion, titre automatique, compaction et comptabilité des tokens.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::compressor::{self, estimate_tokens};
use crate::context_store::{self, OFFCONTEXT_THRESHOLD};
use crate::db::{self, AttachmentInfo, ChatFlags, ChatLink, ChatStats, ChatSummary, CompressionInfo, ExchangeRecord, InputInfo, Source, UsageRow};
use crate::error::{AppError, AppResult};
use crate::keys;
use crate::pricing;
use crate::prompts;
use crate::library;
use crate::providers::cli::{self, Tool};
use crate::providers::{anthropic, gemini, Backend, ChatMsg, ImageData, Provider, StreamRequest, Usage};
use crate::settings::Settings;
use crate::state::{AppState, Ctx, GeminiCache};

pub const EV_START: &str = "claudio:start";
pub const EV_CHUNK: &str = "claudio:chunk";
pub const EV_DONE: &str = "claudio:done";
pub const EV_COMPLETE: &str = "claudio:complete";
pub const EV_STATUS: &str = "claudio:status";
pub const EV_STATS: &str = "claudio:stats";
pub const EV_CHAT: &str = "claudio:chat-updated";

/// Nombre d'échanges récents jamais compactés.
const KEEP_RECENT: usize = 2;
const GEMINI_CACHE_TTL_SECS: u64 = 900;

#[derive(Serialize, Clone)]
struct SourcePayload<'a> {
    exchange_id: &'a str,
    source: Source,
}
#[derive(Serialize, Clone)]
struct ChunkPayload<'a> {
    exchange_id: &'a str,
    source: Source,
    delta: &'a str,
}
#[derive(Serialize, Clone)]
struct DonePayload<'a> {
    exchange_id: &'a str,
    source: Source,
    text: &'a str,
    error: Option<&'a str>,
}
#[derive(Serialize, Clone)]
struct CompletePayload<'a> {
    exchange_id: &'a str,
}
#[derive(Serialize, Clone)]
struct StatusPayload<'a> {
    exchange_id: &'a str,
    message: Option<&'a str>,
}
#[derive(Serialize, Clone)]
struct StatsPayload<'a> {
    chat_id: &'a str,
    stats: &'a ChatStats,
}

/// Accès à l'état partagé avec la durée de vie de l'AppHandle (et non d'un temporaire `State`).
pub fn st(app: &AppHandle) -> &AppState {
    app.state::<AppState>().inner()
}

// ---------------------------------------------------------------------------
// Clés
// ---------------------------------------------------------------------------

/// Clés lues une fois par tâche. `Err` contient le message à afficher dans le panneau concerné.
pub struct Keys {
    pub claude: Result<String, String>,
    pub gemini: Result<String, String>,
}

impl Keys {
    /// En mode abonnement (CLI), aucune clé n'est nécessaire : la CLI utilise sa propre connexion.
    pub fn load(s: &Settings) -> Self {
        let get = |p: Provider| match s.backend(p) {
            Backend::Cli => Ok(String::new()),
            Backend::Api => keys::lookup(p),
        };
        Self { claude: get(Provider::Claude), gemini: get(Provider::Gemini) }
    }
    pub fn get(&self, p: Provider) -> &Result<String, String> {
        match p {
            Provider::Claude => &self.claude,
            Provider::Gemini => &self.gemini,
        }
    }
}

// ---------------------------------------------------------------------------
// Préparation de l'entrée : compresseur RTK + stockage hors-contexte
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Attachment {
    pub name: String,
    pub content: String,
}

/// Entrée brute conservée pour le bouton « Renvoyer en brut ».
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawInput {
    pub text: String,
    pub attachments: Vec<Attachment>,
}

pub struct PreparedDoc {
    pub id: String,
    pub name: String,
    pub content: String,
}

pub struct PreparedInput {
    pub context_prompt: String,
    pub info: InputInfo,
    pub docs: Vec<PreparedDoc>,
    pub rtk_saved_tokens: u64,
}

pub fn new_id(prefix: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!("{prefix}-{t:x}-{n:x}")
}

fn compression_info(c: &compressor::Compressed) -> CompressionInfo {
    CompressionInfo {
        kind: c.kind.as_str().into(),
        label: c.kind.label().into(),
        original_chars: c.original_chars,
        compressed_chars: c.compressed_chars,
        saved_pct: (c.saved_ratio() * 100.0).round() as u32,
    }
}

fn lang_of(name: &str) -> &str {
    let ext = name.rsplit('.').next().unwrap_or_default();
    match ext {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" => "python",
        "json" => "json",
        "toml" => "toml",
        "yml" | "yaml" => "yaml",
        "md" => "markdown",
        "sh" | "bash" => "bash",
        "ps1" => "powershell",
        "sql" => "sql",
        "html" => "html",
        "css" => "css",
        "c" | "h" => "c",
        "cpp" | "hpp" | "cc" => "cpp",
        "cs" => "csharp",
        "go" => "go",
        "java" => "java",
        "kt" => "kotlin",
        "lua" | "luau" => "lua",
        "diff" | "patch" => "diff",
        "log" | "txt" => "text",
        _ => "",
    }
}

pub fn prepare_input(text: &str, attachments: &[Attachment], s: &Settings, no_compress: bool) -> PreparedInput {
    let compress = s.compress_inputs && !no_compress;
    let mut info = InputInfo::default();
    let mut rtk_saved = 0u64;

    let mut body = text.trim().to_string();
    if compress {
        if let Some(c) = compressor::compress(&body) {
            rtk_saved += estimate_tokens(c.original_chars - c.compressed_chars);
            info.text_compression = Some(compression_info(&c));
            body = c.text;
        }
    }

    let mut parts: Vec<String> = Vec::new();
    if !body.is_empty() {
        parts.push(body);
    }
    let mut docs = Vec::new();
    for a in attachments {
        let original_chars = a.content.chars().count();
        let mut content = a.content.clone();
        let mut comp = None;
        if compress {
            if let Some(c) = compressor::compress(&content) {
                rtk_saved += estimate_tokens(c.original_chars - c.compressed_chars);
                comp = Some(compression_info(&c));
                content = c.text;
            }
        }
        let chars = content.chars().count();
        let offcontext = s.offcontext_enabled && chars > OFFCONTEXT_THRESHOLD;
        if offcontext {
            parts.push(format!(
                "[Document joint « {} » — {chars} caractères — stocké hors-contexte : seuls les extraits pertinents sont fournis à chaque question.]",
                a.name
            ));
            docs.push(PreparedDoc { id: new_id("doc"), name: a.name.clone(), content });
        } else {
            let fence = if content.contains("```") { "~~~~" } else { "```" };
            parts.push(format!("Fichier joint « {} » :\n{fence}{}\n{content}\n{fence}", a.name, lang_of(&a.name)));
        }
        info.attachments.push(AttachmentInfo { name: a.name.clone(), chars: original_chars, offcontext, compression: comp });
    }

    PreparedInput { context_prompt: parts.join("\n\n"), info, docs, rtk_saved_tokens: rtk_saved }
}

// ---------------------------------------------------------------------------
// Historique « Fusion Only » + résumé de compaction
// ---------------------------------------------------------------------------

/// Réponse rejouée dans l'historique : la section « Réponse fusionnée » si elle existe
/// (jamais les réponses brutes en double) ; sinon, faute de fusion, la réponse du fournisseur lui-même.
fn history_answer(e: &ExchangeRecord, p: Option<Provider>) -> Option<String> {
    if e.fusion_error.is_none() && !e.fusion_text.trim().is_empty() {
        return Some(prompts::fused_answer(&e.fusion_text).to_string());
    }
    let (own, other) = match p {
        Some(Provider::Gemini) => (&e.gemini_text, &e.claude_text),
        _ => (&e.claude_text, &e.gemini_text),
    };
    [own, other].into_iter().find(|t| !t.trim().is_empty()).map(|t| t.to_string())
}

fn user_text(e: &ExchangeRecord) -> &str {
    if e.context_prompt.trim().is_empty() {
        &e.prompt
    } else {
        &e.context_prompt
    }
}

fn pending_exchanges<'a>(chat: Option<&ChatSummary>, prior: &'a [ExchangeRecord]) -> Vec<&'a ExchangeRecord> {
    let upto = chat.map(|c| c.summary_upto).unwrap_or(0);
    prior.iter().filter(|e| e.created_at > upto).collect()
}

fn build_history(chat: Option<&ChatSummary>, prior: &[ExchangeRecord], p: Provider) -> Vec<ChatMsg> {
    let mut msgs = Vec::new();
    if let Some(summary) = chat.and_then(|c| c.summary.as_deref()).filter(|s| !s.trim().is_empty()) {
        msgs.push(ChatMsg::user(prompts::summary_preamble(summary)));
        msgs.push(ChatMsg::assistant(prompts::SUMMARY_ACK));
    }
    for e in pending_exchanges(chat, prior) {
        if let Some(answer) = history_answer(e, Some(p)) {
            msgs.push(ChatMsg::user(user_text(e)));
            msgs.push(ChatMsg::assistant(answer));
        }
    }
    msgs
}

fn history_chars(chat: Option<&ChatSummary>, prior: &[ExchangeRecord]) -> usize {
    let summary = chat.and_then(|c| c.summary.as_ref()).map(|s| s.len()).unwrap_or(0);
    summary
        + pending_exchanges(chat, prior)
            .iter()
            .map(|e| user_text(e).len() + history_answer(e, None).map(|a| a.len()).unwrap_or(0))
            .sum::<usize>()
}

// ---------------------------------------------------------------------------
// Appels fournisseurs
// ---------------------------------------------------------------------------

pub struct Call<'a> {
    pub provider: Provider,
    pub backend: Backend,
    pub cli_path: &'a str,
    pub key: &'a Result<String, String>,
    pub model: &'a str,
    pub system: Option<&'a str>,
    pub messages: &'a [ChatMsg],
    pub max_tokens: u32,
    pub prompt_cache: bool,
    pub cached_content: Option<&'a str>,
}

impl<'a> Call<'a> {
    pub fn new(
        s: &'a Settings,
        keys: &'a Keys,
        provider: Provider,
        model: &'a str,
        system: Option<&'a str>,
        messages: &'a [ChatMsg],
    ) -> Self {
        Self {
            provider,
            backend: s.backend(provider),
            cli_path: s.cli_path(provider),
            key: keys.get(provider),
            model,
            system,
            messages,
            max_tokens: s.max_tokens,
            prompt_cache: s.prompt_cache,
            cached_content: None,
        }
    }
}

pub async fn call_provider<F: FnMut(&str)>(
    ctx: &Ctx,
    c: &Call<'_>,
    cancel: &AtomicBool,
    out: &mut String,
    on_delta: F,
) -> AppResult<Usage> {
    match c.backend {
        Backend::Cli => {
            let req = StreamRequest {
                api_key: "",
                model: c.model,
                system: c.system,
                messages: c.messages,
                max_tokens: c.max_tokens,
                prompt_cache: false,
                cached_content: None,
            };
            match c.provider {
                Provider::Claude => {
                    let exe = cli::ensure_found(Tool::ClaudeCode, c.cli_path)?;
                    cli::claude_stream(&exe, &ctx.sandbox, &req, cancel, out, on_delta).await
                }
                Provider::Gemini => {
                    let exe = cli::ensure_found(Tool::Antigravity, c.cli_path)?;
                    cli::agy_stream(&exe, &ctx.sandbox, &req, cancel, out, on_delta).await
                }
            }
        }
        Backend::Api => {
            let key = c.key.as_ref().map_err(|e| AppError::Other(e.clone()))?;
            let req = StreamRequest {
                api_key: key,
                model: c.model,
                system: c.system,
                messages: c.messages,
                max_tokens: c.max_tokens,
                prompt_cache: c.prompt_cache,
                cached_content: c.cached_content,
            };
            match c.provider {
                Provider::Claude => anthropic::stream(&ctx.http, &req, cancel, out, on_delta).await,
                Provider::Gemini => gemini::stream(&ctx.http, &req, cancel, out, on_delta).await,
            }
        }
    }
}

/// Appel streamé vers l'UI + persistance du résultat dans l'échange.
async fn run_source(
    app: &AppHandle,
    ctx: &Ctx,
    exchange_id: &str,
    source: Source,
    c: &Call<'_>,
    cancel: &AtomicBool,
) -> (String, Option<String>, Usage) {
    let _ = app.emit(EV_START, SourcePayload { exchange_id, source });
    let mut out = String::new();
    let on_delta = |d: &str| {
        let _ = app.emit(EV_CHUNK, ChunkPayload { exchange_id, source, delta: d });
    };
    let (usage, error) = match call_provider(ctx, c, cancel, &mut out, on_delta).await {
        Ok(u) => (u, None),
        Err(e) => (Usage::default(), Some(e.to_string())),
    };
    let _ = app.emit(EV_DONE, DonePayload { exchange_id, source, text: &out, error: error.as_deref() });
    if let Ok(conn) = st(app).db() {
        if let Err(e) = db::update_source(&conn, exchange_id, source, &out, error.as_deref()) {
            eprintln!("[claudio] sauvegarde {source:?} : {e}");
        }
    }
    (out, error, usage)
}

/// Appel non affiché en direct (titre, compaction, génération JSON) : texte complet.
pub async fn collect(ctx: &Ctx, c: &Call<'_>) -> AppResult<(String, Usage)> {
    let never = AtomicBool::new(false);
    let mut out = String::new();
    let usage = call_provider(ctx, c, &never, &mut out, |_| {}).await?;
    Ok((out.trim().to_string(), usage))
}

// ---------------------------------------------------------------------------
// Comptabilité
// ---------------------------------------------------------------------------

pub fn emit_stats(app: &AppHandle, chat_id: &str) {
    let stats = match st(app).db() {
        Ok(conn) => db::chat_stats(&conn, chat_id),
        Err(e) => Err(e),
    };
    if let Ok(stats) = stats {
        let _ = app.emit(EV_STATS, StatsPayload { chat_id, stats: &stats });
    }
}

#[allow(clippy::too_many_arguments)]
pub fn record_usage(
    app: &AppHandle,
    s: &Settings,
    chat_id: &str,
    exchange_id: Option<&str>,
    role: &str,
    provider: Provider,
    model: &str,
    usage: Usage,
) {
    if usage.input + usage.output + usage.cache_read + usage.cache_write == 0 {
        return;
    }
    // En mode abonnement, rien n'est facturé à l'usage : on compte les tokens, pas d'euros.
    let price = match s.backend(provider) {
        Backend::Api => pricing::find(&s.prices, model),
        Backend::Cli => None,
    };
    let row = UsageRow {
        chat_id,
        exchange_id,
        role,
        provider: provider.as_str(),
        model,
        usage,
        cost_usd: price.map(|p| pricing::cost_usd(p, &usage)).unwrap_or(0.0),
        cache_saved_usd: price.map(|p| pricing::cache_saving_usd(p, &usage)).unwrap_or(0.0),
    };
    if let Ok(conn) = st(app).db() {
        if let Err(e) = db::insert_usage(&conn, &row) {
            eprintln!("[claudio] usage : {e}");
        }
    }
    emit_stats(app, chat_id);
}

/// Économie hors cache : `tokens` est compté une fois par modèle qui l'aurait reçu.
pub fn record_saving(app: &AppHandle, s: &Settings, chat_id: &str, exchange_id: Option<&str>, kind: &str, tokens: u64, models: &[&str]) {
    if tokens == 0 || models.is_empty() {
        return;
    }
    let usd: f64 = models
        .iter()
        .filter_map(|m| pricing::find(&s.prices, m))
        .map(|p| pricing::input_cost_usd(p, tokens))
        .sum();
    if let Ok(conn) = st(app).db() {
        let _ = db::insert_saving(&conn, chat_id, exchange_id, kind, tokens * models.len() as u64, usd);
    }
}

// ---------------------------------------------------------------------------
// Cache Gemini explicite
// ---------------------------------------------------------------------------

/// Met en cache côté Google le préfixe STABLE de la conversation (système + résumé compacté),
/// réutilisé à chaque tour jusqu'à la prochaine compaction. Ne s'active qu'au-delà du seuil
/// minimal ; en cas de refus de l'API (offre gratuite, modèle non compatible), on désactive
/// la tentative pour la session et on reste sur le cache implicite automatique.
async fn gemini_cache(
    app: &AppHandle,
    ctx: &Ctx,
    s: &Settings,
    key: &Result<String, String>,
    chat_id: &str,
    system: Option<&str>,
    prefix: &[ChatMsg],
) -> Option<String> {
    if !s.gemini_explicit_cache || prefix.is_empty() || s.gemini_backend == Backend::Cli {
        return None;
    }
    let Ok(key) = key else { return None };
    let model = s.gemini_model.as_str();
    let chars = system.map(str::len).unwrap_or(0) + prefix.iter().map(|m| m.content.len()).sum::<usize>();
    if estimate_tokens(chars) < s.gemini_cache_min_tokens as u64 {
        return None;
    }

    let mut h = DefaultHasher::new();
    model.hash(&mut h);
    system.hash(&mut h);
    for m in prefix {
        m.content.hash(&mut h);
    }
    let fp = h.finish();

    {
        let state = st(app);
        if state.gemini_cache_disabled.lock().map(|d| d.contains(model)).unwrap_or(true) {
            return None;
        }
        if let Ok(caches) = state.gemini_caches.lock() {
            if let Some(c) = caches.get(&fp) {
                if c.expires > Instant::now() + Duration::from_secs(30) {
                    return Some(c.name.clone());
                }
            }
        }
    }

    match gemini::create_cache(&ctx.http, key, model, system, prefix, GEMINI_CACHE_TTL_SECS).await {
        Ok((name, tokens)) => {
            let state = st(app);
            if let Ok(mut caches) = state.gemini_caches.lock() {
                caches.retain(|_, c| c.expires > Instant::now());
                caches.insert(fp, GeminiCache { name: name.clone(), expires: Instant::now() + Duration::from_secs(GEMINI_CACHE_TTL_SECS) });
            }
            // La création est facturée comme une entrée normale.
            let usage = Usage { input: tokens, ..Default::default() };
            record_usage(app, s, chat_id, None, "cache", Provider::Gemini, model, usage);
            Some(name)
        }
        Err(e) => {
            eprintln!("[claudio] cache Gemini indisponible ({model}) : {e}");
            if let Ok(mut d) = st(app).gemini_cache_disabled.lock() {
                d.insert(model.to_string());
            }
            None
        }
    }
}

// ---------------------------------------------------------------------------
// Échange complet
// ---------------------------------------------------------------------------

pub struct Job {
    pub chat_id: String,
    pub exchange_id: String,
    /// Texte tapé (sert de requête FTS5).
    pub question: String,
    /// Message courant (compressé, pièces jointes incluses ou remplacées par un renvoi).
    pub context_prompt: String,
    pub images: Vec<ImageData>,
    pub fresh_doc_ids: Vec<String>,
    pub flags: ChatFlags,
    pub link: ChatLink,
    pub settings: Settings,
    pub keys: Keys,
    pub cancel: Arc<AtomicBool>,
    pub rtk_saved_tokens: u64,
    pub is_first: bool,
}

fn status(app: &AppHandle, exchange_id: &str, message: Option<&str>) {
    let _ = app.emit(EV_STATUS, StatusPayload { exchange_id, message });
}

fn load_prior(conn: &rusqlite::Connection, chat_id: &str, exclude: &str) -> (Option<ChatSummary>, Vec<ExchangeRecord>) {
    let chat = db::get_chat(conn, chat_id).ok().flatten();
    let prior = db::get_exchanges(conn, chat_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.id != exclude)
        .collect();
    (chat, prior)
}

/// Contexte documentaire injecté dans le message courant : extraits du PDF ouvert (avec pages)
/// ou contenu de la fiche ouverte. Renvoie (bloc, caractères économisés par rapport au document entier).
fn document_context(conn: &rusqlite::Connection, link: &ChatLink, question: &str) -> (Option<String>, usize) {
    if let Some(pdf_id) = link.pdf_id.as_deref() {
        let pdf = library::get_pdf(conn, pdf_id).ok().flatten();
        let title = pdf.as_ref().map(|p| p.title.clone()).unwrap_or_default();
        let indexed = pdf.as_ref().is_some_and(|p| p.indexed);
        let total: usize = conn
            .query_row("SELECT COALESCE(SUM(LENGTH(content)), 0) FROM pdf_chunks WHERE pdf_id = ?1", [pdf_id], |r| r.get::<_, i64>(0))
            .unwrap_or(0) as usize;
        if total == 0 {
            let msg = if indexed {
                "(Ce PDF est un document scanné sans texte extractible : utilise l'outil Capture de zone dans la visionneuse pour envoyer une page ou un schéma.)"
            } else {
                "(Le PDF ouvert n'est pas encore indexé : ouvre-le quelques secondes dans la visionneuse pour extraire son texte.)"
            };
            return (Some(msg.into()), 0);
        }
        // Si le PDF tient dans ~35 000 caractères, on l'envoie en entier pour que l'IA voie tout le document.
        if total <= 35_000 {
            if let Ok((full_text, _)) = library::pages_text(conn, pdf_id, None, None, 35_000) {
                if !full_text.trim().is_empty() {
                    let block = format!(
                        "<contenu_pdf_complet titre=\"{title}\">\n{full_text}\n</contenu_pdf_complet>\n\n{}",
                        prompts::PDF_CONTEXT_RULES
                    );
                    return (Some(block), 0);
                }
            }
        }
        let hits = library::retrieve(conn, pdf_id, question, 14, 24_000).unwrap_or_default();
        if hits.is_empty() {
            return (None, 0);
        }
        let block = format!("{}\n\n{}", library::format_hits(&hits, &title), prompts::PDF_CONTEXT_RULES);
        let saved = total.saturating_sub(block.len());
        return (Some(block), saved);
    }
    if let Some(note_id) = link.note_id.as_deref() {
        if let Ok(Some(note)) = library::get_note(conn, note_id) {
            let body: String = note.content.chars().take(28_000).collect();
            return (Some(format!("<fiche_ouverte titre=\"{}\">\n{body}\n</fiche_ouverte>", note.title)), 0);
        }
    }
    (None, 0)
}

pub async fn run_exchange(app: AppHandle, job: Job) {
    let ctx = st(&app).ctx.clone();
    let s = &job.settings;
    let cancel = job.cancel.as_ref();

    // 1. Compaction automatique si l'historique devient lourd.
    if s.auto_compact {
        let chars = match st(&app).db() {
            Ok(conn) => {
                let (chat, prior) = load_prior(&conn, &job.chat_id, &job.exchange_id);
                history_chars(chat.as_ref(), &prior)
            }
            Err(_) => 0,
        };
        if estimate_tokens(chars) > s.auto_compact_tokens as u64 {
            status(&app, &job.exchange_id, Some("Compaction automatique de la session…"));
            if let Err(e) = compact(&app, &ctx, &job.chat_id, None, Some(&job.exchange_id), s, &job.keys).await {
                eprintln!("[claudio] compaction auto : {e}");
            }
            status(&app, &job.exchange_id, None);
        }
    }

    // 2. Historique + extraits (documents joints FTS5, PDF ouvert, fiche ouverte).
    let (chat, prior, hits, total_doc_chars, doc_ctx, doc_saved) = match st(&app).db() {
        Ok(conn) => {
            let (chat, prior) = load_prior(&conn, &job.chat_id, &job.exchange_id);
            let total = context_store::total_doc_chars(&conn, &job.chat_id).unwrap_or(0);
            let hits = if total > 0 {
                context_store::retrieve(&conn, &job.chat_id, &job.question, &job.fresh_doc_ids).unwrap_or_else(|e| {
                    eprintln!("[claudio] FTS5 : {e}");
                    Vec::new()
                })
            } else {
                Vec::new()
            };
            let (doc_ctx, doc_saved) = document_context(&conn, &job.link, &job.question);
            (chat, prior, hits, total, doc_ctx, doc_saved)
        }
        Err(_) => (None, Vec::new(), Vec::new(), 0, None, 0),
    };

    let mut current = job.context_prompt.clone();
    let mut injected = 0usize;
    if !hits.is_empty() {
        let block = context_store::format_hits(&hits);
        injected = block.len();
        current = format!("{current}\n\n{block}");
    }
    if let Some(block) = &doc_ctx {
        current = format!("{block}\n\n{current}");
    }

    let system = prompts::compose_system(&s.system_prompt, job.flags.caveman, job.flags.ponytail);
    let system = system.as_deref();
    let claude_model = if job.flags.heavy { s.heavy_model.as_str() } else { s.claude_model.as_str() };
    let gemini_model = s.gemini_model_for_backend();

    let mut claude_msgs = build_history(chat.as_ref(), &prior, Provider::Claude);
    claude_msgs.push(ChatMsg::user(current.clone()).with_images(job.images.clone()));

    let mut gemini_msgs = build_history(chat.as_ref(), &prior, Provider::Gemini);
    let has_summary = chat.as_ref().is_some_and(|c| c.summary.as_deref().is_some_and(|x| !x.trim().is_empty()));
    let cached = if has_summary {
        gemini_cache(&app, &ctx, s, &job.keys.gemini, &job.chat_id, system, &gemini_msgs[..2]).await
    } else {
        None
    };
    if cached.is_some() {
        gemini_msgs.drain(..2); // déjà dans le cache, avec le système
    }
    gemini_msgs.push(ChatMsg::user(current).with_images(job.images.clone()));

    // 3. Claude et Gemini en parallèle.
    let claude_call = Call::new(s, &job.keys, Provider::Claude, claude_model, system, &claude_msgs);
    let mut gemini_call = Call::new(s, &job.keys, Provider::Gemini, gemini_model, system, &gemini_msgs);
    gemini_call.cached_content = cached.as_deref();
    let ((c_text, c_err, c_usage), (g_text, g_err, g_usage)) = tokio::join!(
        run_source(&app, &ctx, &job.exchange_id, Source::Claude, &claude_call, cancel),
        run_source(&app, &ctx, &job.exchange_id, Source::Gemini, &gemini_call, cancel),
    );
    let eid = Some(job.exchange_id.as_str());
    record_usage(&app, s, &job.chat_id, eid, "claude", Provider::Claude, claude_model, c_usage);
    record_usage(&app, s, &job.chat_id, eid, "gemini", Provider::Gemini, gemini_model, g_usage);

    // 4. Économies du compresseur et du hors-contexte (par modèle réellement appelé).
    let called: Vec<&str> = [(&job.keys.claude, claude_model), (&job.keys.gemini, gemini_model)]
        .into_iter()
        .filter(|(k, _)| k.is_ok())
        .map(|(_, m)| m)
        .collect();
    record_saving(&app, s, &job.chat_id, eid, "rtk", job.rtk_saved_tokens, &called);
    let fts_saved = total_doc_chars.saturating_sub(injected) + doc_saved;
    if fts_saved > 0 {
        record_saving(&app, s, &job.chat_id, eid, "fts", estimate_tokens(fts_saved), &called);
    }
    emit_stats(&app, &job.chat_id);

    // 5. Fusion automatique (vérification croisée).
    let both_ok = c_err.is_none() && g_err.is_none() && !c_text.trim().is_empty() && !g_text.trim().is_empty();
    if job.flags.auto_fuse && both_ok && !cancel.load(Ordering::Relaxed) {
        let fusion_prompt = match &doc_ctx {
            Some(block) => format!("{block}\n\n{}", job.context_prompt),
            None => job.context_prompt.clone(),
        };
        let fusion = FusionInput {
            chat_id: &job.chat_id,
            exchange_id: &job.exchange_id,
            prompt: &fusion_prompt,
            claude_model,
            claude_text: &c_text,
            gemini_model,
            gemini_text: &g_text,
            caveman: job.flags.caveman,
        };
        run_fusion(&app, &ctx, s, &job.keys, &fusion, cancel).await;
    }

    // 6. Titre automatique au premier échange (modèle léger).
    if job.is_first && s.auto_title && (c_err.is_none() || g_err.is_none()) {
        generate_title(&app, &ctx, s, &job.keys, &job.chat_id, &job.question, &job.context_prompt).await;
    }

    finish(&app, &job.exchange_id);
}

fn finish(app: &AppHandle, exchange_id: &str) {
    st(app).unregister(exchange_id);
    let _ = app.emit(EV_COMPLETE, CompletePayload { exchange_id });
}

// ---------------------------------------------------------------------------
// Fusion
// ---------------------------------------------------------------------------

pub struct FusionInput<'a> {
    pub chat_id: &'a str,
    pub exchange_id: &'a str,
    pub prompt: &'a str,
    pub claude_model: &'a str,
    pub claude_text: &'a str,
    pub gemini_model: &'a str,
    pub gemini_text: &'a str,
    pub caveman: bool,
}

/// Modèle léger pour un fournisseur donné (en mode abonnement Gemini, le modèle de `agy`).
pub fn light_model(s: &Settings, p: Provider) -> &str {
    if p == s.utility_provider {
        if p == Provider::Gemini && s.gemini_backend == Backend::Cli {
            return &s.gemini_cli_model;
        }
        return &s.utility_model;
    }
    s.model_for(p)
}

/// Routage : modèle léger pour une fusion « simple » (réponses courtes sans code ni chiffres
/// sensibles), synthétiseur principal sinon. Retombe sur l'autre si une connexion manque.
fn fusion_target<'a>(s: &'a Settings, keys: &Keys, f: &FusionInput) -> (Provider, &'a str) {
    let simple = f.claude_text.len() + f.gemini_text.len() < 4000
        && !f.claude_text.contains("```")
        && !f.gemini_text.contains("```");
    let light = match s.fusion_routing.as_str() {
        "light" => true,
        "auto" => simple,
        _ => false,
    };
    let main = (s.synthesizer, s.model_for(s.synthesizer));
    let lite = (s.utility_provider, light_model(s, s.utility_provider));
    let (first, second) = if light { (lite, main) } else { (main, lite) };
    if keys.get(first.0).is_ok() {
        first
    } else if keys.get(second.0).is_ok() {
        second
    } else {
        first
    }
}

pub async fn run_fusion(app: &AppHandle, ctx: &Ctx, s: &Settings, keys: &Keys, f: &FusionInput<'_>, cancel: &AtomicBool) {
    let (provider, model) = fusion_target(s, keys, f);
    if let Ok(conn) = st(app).db() {
        let label = if model.is_empty() { provider.as_str() } else { model };
        let _ = db::set_synthesizer(&conn, f.exchange_id, label);
    }
    let system = prompts::compose_fusion_system(&s.fusion_prompt, f.caveman);
    let msgs = vec![ChatMsg::user(prompts::build_fusion_user_message(
        f.prompt,
        f.claude_model,
        f.claude_text,
        f.gemini_model,
        f.gemini_text,
    ))];
    let mut call = Call::new(s, keys, provider, model, Some(system.as_str()), &msgs);
    call.max_tokens = s.max_tokens.max(8192);
    let (_, _, usage) = run_source(app, ctx, f.exchange_id, Source::Fusion, &call, cancel).await;
    record_usage(app, s, f.chat_id, Some(f.exchange_id), "fusion", provider, model, usage);
}

// ---------------------------------------------------------------------------
// Titre automatique
// ---------------------------------------------------------------------------

/// Fournisseur + modèle léger utilisables (bascule sur l'autre fournisseur si besoin).
pub fn utility_call<'a>(s: &'a Settings, keys: &Keys) -> (Provider, &'a str) {
    let p = s.utility_provider;
    if keys.get(p).is_ok() {
        return (p, light_model(s, p));
    }
    let other = match p {
        Provider::Claude => Provider::Gemini,
        Provider::Gemini => Provider::Claude,
    };
    (other, s.model_for(other))
}

pub fn make_title(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("Nouvelle conversation");
    let cleaned: String = line.trim_matches(|c: char| c == '"' || c == '«' || c == '»' || c == '*' || c == '#' || c.is_whitespace()).to_string();
    if cleaned.chars().count() > 60 {
        format!("{}…", cleaned.chars().take(57).collect::<String>().trim_end())
    } else if cleaned.is_empty() {
        "Nouvelle conversation".into()
    } else {
        cleaned
    }
}

async fn generate_title(app: &AppHandle, ctx: &Ctx, s: &Settings, keys: &Keys, chat_id: &str, question: &str, context_prompt: &str) {
    let (provider, model) = utility_call(s, keys);
    let seed = if question.trim().is_empty() { context_prompt } else { question };
    let excerpt: String = seed.chars().take(1500).collect();
    let msgs = vec![ChatMsg::user(format!("Premier message de la conversation :\n\n{excerpt}"))];
    let mut call = Call::new(s, keys, provider, model, Some(prompts::TITLE_PROMPT), &msgs);
    call.max_tokens = 40;
    call.prompt_cache = false;
    let Ok((title, usage)) = collect(ctx, &call).await else { return };
    record_usage(app, s, chat_id, None, "title", provider, model, usage);
    let title = make_title(title.trim_end_matches(['.', '!', '?']));
    if title.is_empty() {
        return;
    }
    let updated = match st(app).db() {
        Ok(conn) => db::rename_chat(&conn, chat_id, &title).and_then(|_| db::get_chat(&conn, chat_id)),
        Err(e) => Err(e),
    };
    if let Ok(Some(chat)) = updated {
        let _ = app.emit(EV_CHAT, &chat);
    }
}

// ---------------------------------------------------------------------------
// Compaction (/compact)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct CompactResult {
    pub chat: ChatSummary,
    pub compacted: usize,
    pub saved_tokens: u64,
}

/// Résume tous les échanges depuis le dernier résumé, sauf les KEEP_RECENT derniers,
/// avec le modèle léger. Le résumé remplace ces échanges dans l'historique envoyé aux IA
/// (ils restent visibles dans l'interface).
pub async fn compact(
    app: &AppHandle,
    ctx: &Ctx,
    chat_id: &str,
    focus: Option<&str>,
    exclude_id: Option<&str>,
    s: &Settings,
    keys: &Keys,
) -> AppResult<CompactResult> {
    let (chat, prior) = {
        let conn = st(app).db()?;
        let chat = db::get_chat(&conn, chat_id)?.ok_or_else(|| AppError::other("Conversation introuvable."))?;
        let prior: Vec<ExchangeRecord> = db::get_exchanges(&conn, chat_id)?
            .into_iter()
            .filter(|e| Some(e.id.as_str()) != exclude_id)
            .collect();
        (chat, prior)
    };
    let pending = pending_exchanges(Some(&chat), &prior);
    if pending.len() <= KEEP_RECENT {
        return Err(AppError::other(format!(
            "Rien à compacter : il faut plus de {KEEP_RECENT} échanges depuis le dernier résumé."
        )));
    }
    let to_compact = &pending[..pending.len() - KEEP_RECENT];

    let mut transcript = String::new();
    for (i, e) in to_compact.iter().enumerate() {
        let answer = history_answer(e, None).unwrap_or_else(|| "(pas de réponse)".into());
        transcript.push_str(&format!("### Échange {}\n**Utilisateur :**\n{}\n\n**Assistant :**\n{}\n\n", i + 1, user_text(e), answer));
    }
    let mut request = String::new();
    if let Some(prev) = chat.summary.as_deref().filter(|p| !p.trim().is_empty()) {
        request.push_str(&format!("## Résumé existant (à fusionner avec les nouveaux échanges)\n\n{prev}\n\n"));
    }
    if let Some(f) = focus.map(str::trim).filter(|f| !f.is_empty()) {
        request.push_str(&format!("## Focus demandé par l'utilisateur\nConserve en priorité et en détail tout ce qui concerne : {f}\n\n"));
    }
    request.push_str(&format!("## Échanges à compacter\n\n{transcript}"));

    let (provider, model) = utility_call(s, keys);
    let msgs = vec![ChatMsg::user(request.clone())];
    let mut call = Call::new(s, keys, provider, model, Some(prompts::COMPACT_PROMPT), &msgs);
    call.max_tokens = 4096;
    call.prompt_cache = false;
    let (summary, usage) = collect(ctx, &call).await?;
    if summary.is_empty() {
        return Err(AppError::other("Le modèle léger a renvoyé un résumé vide."));
    }
    record_usage(app, s, chat_id, None, "compact", provider, model, usage);

    let upto = to_compact.last().map(|e| e.created_at).unwrap_or(chat.summary_upto);
    let saved_tokens = estimate_tokens(request.len().saturating_sub(summary.len()));
    let updated = {
        let conn = st(app).db()?;
        db::set_summary(&conn, chat_id, &summary, upto, to_compact.len() as i64)?;
        db::get_chat(&conn, chat_id)?.ok_or_else(|| AppError::other("Conversation introuvable."))?
    };
    record_saving(app, s, chat_id, None, "compact", saved_tokens, &[s.claude_model.as_str(), s.gemini_model_for_backend()]);
    emit_stats(app, chat_id);
    let _ = app.emit(EV_CHAT, &updated);
    Ok(CompactResult { chat: updated, compacted: to_compact.len(), saved_tokens })
}
