//! Commandes Tauri exposées au frontend (`invoke("nom", { argsEnCamelCase })`).

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::context_store;
use crate::course;
use crate::db::{self, ChatFlags, ChatLink, ChatStats, ChatSummary, ExchangeRecord, InputInfo, NewExchange};
use crate::library::{self, Folder, Note, NoteInput, PdfDoc, PdfHit};
use crate::providers::cli::{self, CliInfo, Tool};
use crate::providers::{Backend, ImageData};
use crate::error::{AppError, AppResult};
use crate::keys;
use crate::orchestrator::{self, Attachment, CompactResult, FusionInput, Job, Keys, RawInput};
use crate::prompts::DEFAULT_FUSION_PROMPT;
use crate::providers::{anthropic, gemini, ModelInfo, Provider};
use crate::settings::{self, Settings};
use crate::state::AppState;

// ---------- Paramètres ----------

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<Settings> {
    settings::load(&*state.db()?)
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: Settings) -> AppResult<Settings> {
    let mut s = settings.sanitized();
    let conn = state.db()?;
    // Le serveur Wi-Fi (activation, port, jeton) ne se règle que par les commandes `lan_*` :
    // une copie périmée des réglages ne doit jamais écraser le jeton d'appairage.
    let current = settings::load(&conn)?;
    s.lan_enabled = current.lan_enabled;
    s.lan_port = current.lan_port;
    s.lan_token = current.lan_token;
    settings::save(&conn, &s)?;
    Ok(s)
}

#[tauri::command]
pub fn default_fusion_prompt() -> &'static str {
    DEFAULT_FUSION_PROMPT
}

// ---------- Clés API (jamais renvoyées au frontend) ----------

#[derive(Serialize)]
pub struct KeyStatus {
    claude: bool,
    gemini: bool,
}

#[tauri::command]
pub async fn key_status() -> AppResult<KeyStatus> {
    Ok(KeyStatus {
        claude: keys::get(Provider::Claude)?.is_some(),
        gemini: keys::get(Provider::Gemini)?.is_some(),
    })
}

#[tauri::command]
pub async fn save_api_key(provider: Provider, key: String) -> AppResult<()> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::other("Clé vide."));
    }
    keys::set(provider, key)
}

#[tauri::command]
pub async fn delete_api_key(provider: Provider) -> AppResult<()> {
    keys::delete(provider)
}

#[derive(Serialize)]
pub struct TestResult {
    ok: bool,
    message: String,
    models: Vec<String>,
}

/// Teste une clé (celle saisie, ou à défaut celle enregistrée) en listant les modèles disponibles.
#[tauri::command]
pub async fn test_api_key(state: State<'_, AppState>, provider: Provider, key: Option<String>) -> AppResult<TestResult> {
    let key = match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        Some(k) => k,
        None => match keys::get(provider)? {
            Some(k) => k,
            None => return Ok(TestResult { ok: false, message: "Aucune clé à tester.".into(), models: vec![] }),
        },
    };
    let http = state.ctx.http.clone();
    let res = match provider {
        Provider::Claude => anthropic::list_models(&http, &key).await,
        Provider::Gemini => gemini::list_models(&http, &key).await,
    };
    Ok(match res {
        Ok(models) => TestResult {
            ok: true,
            message: format!("Clé valide — {} modèles disponibles.", models.len()),
            models: models.into_iter().map(|m| m.id).collect(),
        },
        Err(e) => TestResult { ok: false, message: e.to_string(), models: vec![] },
    })
}

/// Modèles disponibles pour la clé enregistrée (sélecteur de modèles de l'en-tête).
#[tauri::command]
pub async fn list_models(state: State<'_, AppState>, provider: Provider) -> AppResult<Vec<ModelInfo>> {
    let s = {
        let conn = state.db()?;
        settings::load(&conn)?
    };
    if s.backend(provider) == Backend::Cli {
        return Ok(match provider {
            // Claude Code accepte les identifiants complets de l'API et les alias.
            Provider::Claude => ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "opus", "sonnet", "haiku"]
                .iter()
                .map(|m| ModelInfo { id: m.to_string(), display_name: m.to_string() })
                .collect(),
            Provider::Gemini => cli::agy_models(&s.gemini_cli_path)
                .await
                .into_iter()
                .map(|m| ModelInfo { display_name: m.clone(), id: m })
                .collect(),
        });
    }
    let Some(key) = keys::get(provider)? else {
        return Ok(Vec::new());
    };
    let http = state.ctx.http.clone();
    match provider {
        Provider::Claude => anthropic::list_models(&http, &key).await,
        Provider::Gemini => gemini::list_models(&http, &key).await,
    }
}

// ---------- Conversations ----------

#[tauri::command]
pub fn list_chats(state: State<'_, AppState>) -> AppResult<Vec<ChatSummary>> {
    db::list_chats(&*state.db()?)
}

#[tauri::command]
pub fn get_exchanges(state: State<'_, AppState>, chat_id: String) -> AppResult<Vec<ExchangeRecord>> {
    db::get_exchanges(&*state.db()?, &chat_id)
}

#[tauri::command]
pub fn rename_chat(state: State<'_, AppState>, chat_id: String, title: String) -> AppResult<()> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::other("Titre vide."));
    }
    db::rename_chat(&*state.db()?, &chat_id, title)
}

#[tauri::command]
pub fn delete_chat(state: State<'_, AppState>, chat_id: String) -> AppResult<()> {
    db::delete_chat(&*state.db()?, &chat_id)
}

#[tauri::command]
pub fn set_chat_flags(state: State<'_, AppState>, chat_id: String, flags: ChatFlags) -> AppResult<()> {
    db::set_chat_flags(&*state.db()?, &chat_id, &flags)
}

#[tauri::command]
pub fn get_chat_stats(state: State<'_, AppState>, chat_id: String) -> AppResult<ChatStats> {
    db::chat_stats(&*state.db()?, &chat_id)
}

// ---------- Envoi ----------

#[derive(Debug, Deserialize)]
pub struct SendOptions {
    pub caveman: bool,
    pub ponytail: bool,
    pub auto_fuse: bool,
    #[serde(default)]
    pub heavy: bool,
    #[serde(default)]
    pub no_compress: bool,
}

#[derive(Serialize)]
pub struct SendResult {
    input: InputInfo,
}

/// Prépare l'entrée (compression, hors-contexte), l'enregistre, puis lance l'échange en tâche de fond.
/// Les ids sont générés par le frontend pour qu'il puisse afficher l'échange avant le premier événement.
#[tauri::command]
pub async fn send_message(
    app: AppHandle,
    state: State<'_, AppState>,
    chat_id: String,
    exchange_id: String,
    text: String,
    attachments: Vec<Attachment>,
    images: Option<Vec<ImageData>>,
    link: Option<ChatLink>,
    options: SendOptions,
) -> AppResult<SendResult> {
    let images = images.unwrap_or_default();
    let link = link.unwrap_or_default();
    if text.trim().is_empty() && attachments.is_empty() && images.is_empty() {
        return Err(AppError::other("Message vide."));
    }
    let settings = {
        let conn = state.db()?;
        settings::load(&conn)?
    };
    let mut prepared = orchestrator::prepare_input(&text, &attachments, &settings, options.no_compress);

    let compressed_any = prepared.info.text_compression.is_some()
        || prepared.info.attachments.iter().any(|a| a.compression.is_some());
    let raw_json = if compressed_any {
        Some(serde_json::to_string(&RawInput { text: text.clone(), attachments: attachments.clone() })?)
    } else {
        None
    };
    prepared.info.has_raw = raw_json.is_some();
    prepared.info.images = images.iter().map(|i| format!("data:{};base64,{}", i.media_type, i.data)).collect();
    if prepared.context_prompt.trim().is_empty() && !images.is_empty() {
        prepared.context_prompt = "Analyse cette image.".into();
    }

    let flags = ChatFlags { caveman: options.caveman, ponytail: options.ponytail, auto_fuse: options.auto_fuse, heavy: options.heavy };
    let title_seed = if !text.trim().is_empty() {
        text.as_str()
    } else if let Some(a) = attachments.first() {
        a.name.as_str()
    } else {
        "Analyse d'image"
    };
    let title = orchestrator::make_title(title_seed);

    let mut stored_link = ChatLink::default();
    let images_json = if images.is_empty() { None } else { Some(serde_json::to_string(&prepared.info.images)?) };
    let is_first = {
        let conn = state.db()?;
        db::upsert_chat(&conn, &chat_id, &title, &flags, &link)?;
        // Le lien vers le document reste celui de la création de la conversation.
        let link_now = db::get_chat(&conn, &chat_id)?
            .map(|c| ChatLink { folder_id: c.folder_id, pdf_id: c.pdf_id, note_id: c.note_id })
            .unwrap_or_default();
        stored_link = link_now;
        let is_first = db::count_exchanges(&conn, &chat_id)? == 0;
        db::insert_exchange(
            &conn,
            &NewExchange {
                id: &exchange_id,
                chat_id: &chat_id,
                prompt: text.trim(),
                context_prompt: &prepared.context_prompt,
                input: &prepared.info,
                raw_json: raw_json.as_deref(),
                images_json: images_json.as_deref(),
                claude_model: if flags.heavy { settings.heavy_model.as_str() } else { settings.claude_model.as_str() },
                gemini_model: settings.gemini_model_for_backend(),
            },
        )?;
        for d in &prepared.docs {
            context_store::store_document(&conn, &d.id, &chat_id, &d.name, &d.content)?;
        }
        is_first
    };

    let cancel = state.register(&exchange_id);
    let job = Job {
        chat_id,
        exchange_id,
        question: text,
        context_prompt: prepared.context_prompt,
        images,
        fresh_doc_ids: prepared.docs.iter().map(|d| d.id.clone()).collect(),
        flags,
        link: stored_link,
        keys: Keys::load(&settings),
        settings,
        cancel,
        rtk_saved_tokens: prepared.rtk_saved_tokens,
        is_first,
    };
    tauri::async_runtime::spawn(orchestrator::run_exchange(app, job));
    Ok(SendResult { input: prepared.info })
}

/// Entrée brute d'un échange compressé (pour « Renvoyer en brut »).
#[tauri::command]
pub fn get_raw_input(state: State<'_, AppState>, exchange_id: String) -> AppResult<Option<RawInput>> {
    let raw = db::get_raw_json(&*state.db()?, &exchange_id)?;
    Ok(raw.and_then(|r| serde_json::from_str(&r).ok()))
}

/// Lance (ou relance) la fusion d'un échange existant — bouton « Fusionner ».
#[tauri::command]
pub async fn fuse_exchange(app: AppHandle, state: State<'_, AppState>, exchange_id: String) -> AppResult<()> {
    if state.is_running(&exchange_id) {
        return Err(AppError::other("Cet échange est encore en cours de génération."));
    }
    let (settings, ex, chat) = {
        let conn = state.db()?;
        let s = settings::load(&conn)?;
        let ex = db::get_exchange(&conn, &exchange_id)?.ok_or_else(|| AppError::other("Échange introuvable."))?;
        let chat = db::get_chat(&conn, &ex.chat_id)?;
        (s, ex, chat)
    };
    if ex.claude_text.trim().is_empty() || ex.gemini_text.trim().is_empty() {
        return Err(AppError::other("Il faut les deux réponses (Claude et Gemini) pour fusionner."));
    }
    let caveman = chat.map(|c| c.caveman).unwrap_or(false);
    let cancel = state.register(&exchange_id);
    tauri::async_runtime::spawn(async move {
        let ctx = app.state::<AppState>().ctx.clone();
        let keys = Keys::load(&settings);
        let prompt = if ex.context_prompt.trim().is_empty() { ex.prompt.clone() } else { ex.context_prompt.clone() };
        let input = FusionInput {
            chat_id: &ex.chat_id,
            exchange_id: &ex.id,
            prompt: &prompt,
            claude_model: &ex.claude_model,
            claude_text: &ex.claude_text,
            gemini_model: &ex.gemini_model,
            gemini_text: &ex.gemini_text,
            caveman,
        };
        orchestrator::run_fusion(&app, &ctx, &settings, &keys, &input, &cancel).await;
        app.state::<AppState>().unregister(&ex.id);
        use tauri::Emitter;
        let _ = app.emit(orchestrator::EV_COMPLETE, serde_json::json!({ "exchange_id": ex.id }));
    });
    Ok(())
}

#[tauri::command]
pub fn cancel_exchange(state: State<'_, AppState>, exchange_id: String) {
    state.cancel(&exchange_id);
}

/// `/compact [focus]` ou bouton « Compacter la session ».
#[tauri::command]
pub async fn compact_chat(app: AppHandle, state: State<'_, AppState>, chat_id: String, focus: Option<String>) -> AppResult<CompactResult> {
    let settings = {
        let conn = state.db()?;
        settings::load(&conn)?
    };
    let ctx = state.ctx.clone();
    let keys = Keys::load(&settings);
    orchestrator::compact(&app, &ctx, &chat_id, focus.as_deref(), None, &settings, &keys).await
}

// ---------- Connexion par abonnement (CLI) ----------

#[derive(Serialize)]
pub struct CliStatus {
    claude: CliInfo,
    gemini: CliInfo,
}

#[tauri::command]
pub async fn cli_status(state: State<'_, AppState>) -> AppResult<CliStatus> {
    let s = {
        let conn = state.db()?;
        settings::load(&conn)?
    };
    let (claude, gemini) = tokio::join!(
        cli::info(Tool::ClaudeCode, &s.claude_cli_path),
        cli::info(Tool::Antigravity, &s.gemini_cli_path)
    );
    Ok(CliStatus { claude, gemini })
}

/// Ouvre une console avec la CLI pour la connexion initiale au compte (une seule fois).
#[tauri::command]
pub fn open_cli_login(state: State<'_, AppState>, provider: Provider) -> AppResult<()> {
    let s = settings::load(&*state.db()?)?;
    match provider {
        Provider::Claude => cli::open_login(Tool::ClaudeCode, &s.claude_cli_path),
        Provider::Gemini => cli::open_login(Tool::Antigravity, &s.gemini_cli_path),
    }
}

/// Installe Claude Code ou Antigravity CLI (assistant de premier lancement).
#[tauri::command]
pub async fn install_cli(provider: Provider) -> AppResult<String> {
    cli::install(match provider {
        Provider::Claude => Tool::ClaudeCode,
        Provider::Gemini => Tool::Antigravity,
    })
    .await
}

/// Envoie « Réponds OK » via la CLI pour vérifier connexion et quota.
#[tauri::command]
pub async fn test_cli(state: State<'_, AppState>, provider: Provider) -> AppResult<String> {
    let s = {
        let conn = state.db()?;
        settings::load(&conn)?
    };
    let mut s2 = s.clone();
    match provider {
        Provider::Claude => s2.claude_backend = Backend::Cli,
        Provider::Gemini => s2.gemini_backend = Backend::Cli,
    }
    let keys = Keys::load(&s2);
    let msgs = vec![crate::providers::ChatMsg::user("Réponds uniquement : OK")];
    let model = match provider {
        Provider::Claude => s2.claude_model.as_str(),
        Provider::Gemini => s2.gemini_cli_model.as_str(),
    };
    let mut call = orchestrator::Call::new(&s2, &keys, provider, model, None, &msgs);
    call.max_tokens = 20;
    let started = std::time::Instant::now();
    let (text, _) = orchestrator::collect(&state.ctx, &call).await?;
    Ok(format!("Connexion OK en {:.1} s — réponse : « {} »", started.elapsed().as_secs_f32(), text.chars().take(40).collect::<String>()))
}

// ---------- Bibliothèque ----------

#[derive(Serialize)]
pub struct Library {
    folders: Vec<Folder>,
    pdfs: Vec<PdfDoc>,
    notes: Vec<Note>,
}

#[tauri::command]
pub fn get_library(state: State<'_, AppState>) -> AppResult<Library> {
    let conn = state.db()?;
    Ok(Library { folders: library::list_folders(&conn)?, pdfs: library::list_pdfs(&conn)?, notes: library::list_notes(&conn)? })
}

#[tauri::command]
pub fn create_folder(state: State<'_, AppState>, parent_id: Option<String>, name: String, kind: Option<String>) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::other("Nom vide."));
    }
    let id = orchestrator::new_id("dir");
    library::create_folder(&*state.db()?, &id, parent_id.as_deref(), name, kind.as_deref().unwrap_or("folder"))?;
    Ok(id)
}

#[tauri::command]
pub fn rename_folder(state: State<'_, AppState>, folder_id: String, name: String) -> AppResult<()> {
    library::rename_folder(&*state.db()?, &folder_id, name.trim())
}

#[tauri::command]
pub fn move_folder(state: State<'_, AppState>, folder_id: String, parent_id: Option<String>) -> AppResult<()> {
    library::move_folder(&*state.db()?, &folder_id, parent_id.as_deref())
}

#[tauri::command]
pub fn delete_folder(state: State<'_, AppState>, folder_id: String) -> AppResult<()> {
    library::delete_folder(&*state.db()?, &folder_id)
}

/// Import depuis la boîte de dialogue « Ouvrir » (chemins sur le disque).
#[tauri::command]
pub async fn import_pdf_paths(state: State<'_, AppState>, paths: Vec<String>, folder_id: Option<String>) -> AppResult<Vec<PdfDoc>> {
    let mut out = Vec::new();
    for p in paths {
        let path = std::path::PathBuf::from(&p);
        let bytes = tokio::fs::read(&path).await.map_err(|e| AppError::other(format!("lecture de {p} : {e}")))?;
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("document.pdf").to_string();
        let conn = state.db()?;
        out.push(library::import_pdf(&conn, &state.pdf_dir(), &orchestrator::new_id("pdf"), &name, &bytes, folder_id.as_deref())?);
    }
    Ok(out)
}

pub(crate) fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Import par glisser-déposer : octets bruts dans le corps de la requête (pas de JSON géant),
/// nom et dossier dans les en-têtes `x-file-name` / `x-folder-id` (encodés URL).
#[tauri::command]
pub fn import_pdf_bytes(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> AppResult<PdfDoc> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::other("corps de requête inattendu (octets bruts attendus)"));
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(percent_decode).filter(|v| !v.is_empty());
    let name = header("x-file-name").unwrap_or_else(|| "document.pdf".into());
    let folder = header("x-folder-id");
    let conn = state.db()?;
    library::import_pdf(&conn, &state.pdf_dir(), &orchestrator::new_id("pdf"), &name, bytes, folder.as_deref())
}

/// Octets du PDF pour le lecteur (réponse binaire, sans passer par JSON).
#[tauri::command]
pub async fn read_pdf(state: State<'_, AppState>, pdf_id: String) -> AppResult<tauri::ipc::Response> {
    let path = library::pdf_path(&*state.db()?, &pdf_id)?;
    let bytes = tokio::fs::read(&path).await.map_err(|e| AppError::other(format!("lecture du PDF : {e}")))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn index_pdf(state: State<'_, AppState>, pdf_id: String, pages: Vec<String>) -> AppResult<usize> {
    library::index_pages(&*state.db()?, &pdf_id, &pages)
}

#[tauri::command]
pub fn search_pdf(state: State<'_, AppState>, pdf_id: String, query: String) -> AppResult<Vec<PdfHit>> {
    library::search_pdf(&*state.db()?, &pdf_id, &query)
}

#[tauri::command]
pub fn update_pdf(state: State<'_, AppState>, pdf_id: String, title: Option<String>, folder_id: Option<String>, move_folder: Option<bool>) -> AppResult<()> {
    let folder = if move_folder.unwrap_or(false) { Some(folder_id.as_deref()) } else { None };
    library::update_pdf(&*state.db()?, &pdf_id, title.as_deref(), folder)
}

#[tauri::command]
pub fn delete_pdf(state: State<'_, AppState>, pdf_id: String) -> AppResult<()> {
    library::delete_pdf(&*state.db()?, &pdf_id)
}

// ---------------------------------------------------------------------------
// Cours vivants (« Ajouter au cours ») : versions du texte d'un cours créé par Claudio
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct CourseStatus {
    /// « course » : versions disponibles ; « legacy » : ancien cours Claudio sans versions ; « none » : PDF importé.
    kind: &'static str,
    n: i64,
    versions: Vec<course::VersionInfo>,
}

#[tauri::command]
pub fn course_status(state: State<'_, AppState>, pdf_id: String) -> AppResult<CourseStatus> {
    let conn = state.db()?;
    let versions = course::versions(&conn, &pdf_id)?;
    if let Some(n) = versions.first().map(|v| v.n) {
        return Ok(CourseStatus { kind: "course", n, versions });
    }
    let bytes = std::fs::read(library::pdf_path(&conn, &pdf_id)?).unwrap_or_default();
    Ok(CourseStatus { kind: if course::is_claudio_pdf(&bytes) { "legacy" } else { "none" }, n: 0, versions })
}

#[tauri::command]
pub fn course_version(state: State<'_, AppState>, pdf_id: String, n: i64) -> AppResult<String> {
    course::version(&*state.db()?, &pdf_id, n)?.ok_or_else(|| AppError::other("Version introuvable."))
}

/// Version 1 d'un cours qui vient d'être créé (photos, enregistrement). Sans effet s'il a déjà des versions.
#[tauri::command]
pub fn course_init(state: State<'_, AppState>, pdf_id: String, markdown: String, label: String) -> AppResult<i64> {
    let conn = state.db()?;
    match course::latest(&conn, &pdf_id)? {
        Some((n, _)) => Ok(n),
        None => course::save_version(&conn, &pdf_id, 0, &markdown, &label),
    }
}

/// Remplace le PDF du cours (construit par l'interface, en base64) et enregistre la nouvelle version.
#[tauri::command]
pub fn course_apply(state: State<'_, AppState>, pdf_id: String, base_n: i64, markdown: String, label: String, pdf: String) -> AppResult<i64> {
    let bytes = crate::transcribe::b64_decode(&pdf).map_err(AppError::other)?;
    if !bytes.starts_with(b"%PDF") {
        return Err(AppError::other("Le nouveau PDF du cours est invalide."));
    }
    let conn = state.db()?;
    course::check_base(&conn, &pdf_id, base_n)?;
    let path = library::pdf_path(&conn, &pdf_id)?;
    let tmp = path.with_extension("pdf.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| AppError::other(format!("écriture du PDF : {e}")))?;
    std::fs::rename(&tmp, &path).map_err(|e| AppError::other(format!("remplacement du PDF : {e}")))?;
    conn.execute("UPDATE pdfs SET size = ?2, indexed = 0 WHERE id = ?1", rusqlite::params![pdf_id, bytes.len() as i64])?;
    course::save_version(&conn, &pdf_id, base_n, &markdown, &label)
}

#[tauri::command]
pub fn get_note(state: State<'_, AppState>, note_id: String) -> AppResult<Option<Note>> {
    library::get_note(&*state.db()?, &note_id)
}

#[tauri::command]
pub fn save_note(state: State<'_, AppState>, note: NoteInput) -> AppResult<Note> {
    library::upsert_note(&*state.db()?, &note)
}

#[tauri::command]
pub fn delete_note(state: State<'_, AppState>, note_id: String) -> AppResult<()> {
    library::delete_note(&*state.db()?, &note_id)
}

#[tauri::command]
pub fn append_to_note(state: State<'_, AppState>, note_id: String, text: String) -> AppResult<Note> {
    library::append_to_note(&*state.db()?, &note_id, &text)
}

/// Écrit un fichier texte choisi via la boîte « Enregistrer sous » (export .md, CSV…).
/// Texte d'un .docx joint au chat (octets bruts en entrée).
#[tauri::command]
pub fn extract_docx(request: tauri::ipc::Request<'_>) -> AppResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::other("corps de requête inattendu (octets bruts attendus)"));
    };
    crate::docx::docx_text(bytes)
}

/// Copie un PDF de la bibliothèque à l'emplacement choisi par l'utilisateur.
#[tauri::command]
pub async fn save_pdf_copy(state: State<'_, AppState>, pdf_id: String, path: String) -> AppResult<()> {
    if pdf_id.is_empty() || pdf_id.contains(['/', '\\', '.']) {
        return Err(AppError::other("identifiant de PDF invalide"));
    }
    let src = state.pdf_dir().join(format!("{pdf_id}.pdf"));
    tokio::fs::copy(&src, &path).await.map_err(|e| AppError::other(format!("copie vers {path} : {e}")))?;
    Ok(())
}

#[tauri::command]
pub async fn write_text_file(path: String, content: String) -> AppResult<()> {
    tokio::fs::write(&path, content).await.map_err(|e| AppError::other(format!("écriture de {path} : {e}")))
}
