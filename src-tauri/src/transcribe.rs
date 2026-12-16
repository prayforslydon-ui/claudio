//! Enregistreur de cours : dictée Whisper locale (processeur seul), bloc par bloc, en direct.
//! L'audio n'est jamais stocké : seul le texte transcrit est gardé, jusqu'à la création du cours.

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::orchestrator::st;
use crate::settings;
pub use crate::transcribe_util::{b64_decode, model_file, pcm_from_bytes, pick_model, split_words, too_slow};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS recordings (
    id         TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    title      TEXT,
    transcript TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'recording',
    last_seq   INTEGER NOT NULL DEFAULT -1
);";

const SAMPLE_RATE: u64 = 16_000;
const EV_TRANSCRIPT: &str = "claudio:transcript";
const EV_PROGRESS: &str = "claudio:model-progress";
const EV_DOWNGRADE: &str = "claudio:transcribe-downgrade";

#[derive(Debug, Clone, Serialize)]
pub struct Recording {
    pub id: String,
    pub created_at: i64,
    pub title: Option<String>,
    pub transcript: String,
    pub status: String,
    pub last_seq: i64,
}

#[derive(Serialize)]
pub struct ChunkResult {
    pub text: String,
    /// Blocs en attente du moteur (la transcription prend du retard si > 1).
    pub behind: u32,
}

#[derive(Serialize)]
pub struct ModelStatus {
    pub small: bool,
    pub base: bool,
    pub active: String,
}

// ---------------------------------------------------------------------------
// Base de données
// ---------------------------------------------------------------------------

pub fn ensure_recording(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("INSERT OR IGNORE INTO recordings (id, created_at) VALUES (?1, ?2)", params![id, now_ms()])?;
    Ok(())
}

/// Vrai si ce bloc n'a pas encore été transcrit (les renvois du téléphone sont ignorés).
pub fn should_transcribe(conn: &Connection, id: &str, seq: i64) -> AppResult<bool> {
    let last: Option<i64> = conn.query_row("SELECT last_seq FROM recordings WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    Ok(last.map(|l| seq > l).unwrap_or(true))
}

/// Ajoute le texte d'un bloc. Renvoie `false` sans rien modifier si le bloc est déjà connu.
pub fn append_chunk(conn: &Connection, id: &str, seq: i64, text: &str) -> AppResult<bool> {
    let n = conn.execute(
        "UPDATE recordings
            SET transcript = CASE WHEN ?3 = '' THEN transcript WHEN transcript = '' THEN ?3 ELSE transcript || ' ' || ?3 END,
                last_seq = ?2
          WHERE id = ?1 AND last_seq < ?2",
        params![id, seq, text.trim()],
    )?;
    Ok(n > 0)
}

fn get(conn: &Connection, id: &str) -> AppResult<Option<Recording>> {
    Ok(conn
        .query_row(
            "SELECT id, created_at, title, transcript, status, last_seq FROM recordings WHERE id = ?1",
            [id],
            |r| Ok(Recording { id: r.get(0)?, created_at: r.get(1)?, title: r.get(2)?, transcript: r.get(3)?, status: r.get(4)?, last_seq: r.get(5)? }),
        )
        .optional()?)
}

/// Enregistre le texte (corrigé par l'utilisateur) avant l'appel à l'IA.
pub fn set_transcript(conn: &Connection, id: &str, transcript: &str) -> AppResult<()> {
    ensure_recording(conn, id)?;
    conn.execute("UPDATE recordings SET transcript = ?2 WHERE id = ?1", params![id, transcript])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Modèles Whisper
// ---------------------------------------------------------------------------

fn models_dir(app: &AppHandle) -> std::path::PathBuf {
    st(app).data_dir.join("models")
}

fn model_path(app: &AppHandle, name: &str) -> AppResult<std::path::PathBuf> {
    Ok(models_dir(app).join(model_file(name).map_err(AppError::other)?))
}

#[tauri::command]
pub fn transcribe_model_status(app: AppHandle) -> AppResult<ModelStatus> {
    let active = settings::load(&*st(&app).db()?)?.transcribe_model;
    Ok(ModelStatus { small: model_path(&app, "small")?.exists(), base: model_path(&app, "base")?.exists(), active })
}

static DOWNLOADING: AtomicBool = AtomicBool::new(false);

/// Télécharge un modèle dans `<fichier>.part` (reprise par `Range`), puis le renomme.
#[tauri::command]
pub async fn transcribe_model_download(app: AppHandle, name: String) -> AppResult<()> {
    let dest = model_path(&app, &name)?;
    if dest.exists() {
        return Ok(());
    }
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err(AppError::other("Un téléchargement du moteur de dictée est déjà en cours."));
    }
    // Tâche détachée : si la requête du téléphone est coupée, le téléchargement continue sur le PC.
    let task = tauri::async_runtime::spawn(async move {
        let _reset = Reset(&DOWNLOADING);
        download(&app, &name, &dest).await
    });
    task.await.map_err(|e| AppError::other(e.to_string()))?
}

/// Remet un drapeau à faux quand la tâche se termine, même interrompue.
struct Reset(&'static AtomicBool);
impl Drop for Reset {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Décompte des blocs en attente du moteur, juste même si la requête est abandonnée pendant l'attente.
struct Waiting;
impl Waiting {
    fn new() -> Self {
        PENDING.fetch_add(1, Ordering::SeqCst);
        Waiting
    }
}
impl Drop for Waiting {
    fn drop(&mut self) {
        PENDING.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn download(app: &AppHandle, name: &str, dest: &std::path::Path) -> AppResult<()> {
    use futures_util::StreamExt;
    let io = |e: std::io::Error| AppError::other(format!("Écriture du modèle : {e}"));
    let file = model_file(name).map_err(AppError::other)?;
    std::fs::create_dir_all(models_dir(app)).map_err(io)?;
    let part = dest.with_extension("bin.part");
    let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let url = format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{file}");
    let mut req = st(app).ctx.http.get(url);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let resp = req.send().await?;
    let resumed = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if !resp.status().is_success() {
        return Err(AppError::other(format!("Téléchargement du moteur de dictée : HTTP {}", resp.status())));
    }
    let start = if resumed { have } else { 0 };
    let total = start + resp.content_length().unwrap_or(0);
    let mut out = std::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(&part).map_err(io)?;
    let mut done = start;
    let mut last_emit = Instant::now();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        out.write_all(&chunk).map_err(io)?;
        done += chunk.len() as u64;
        if last_emit.elapsed().as_millis() >= 1000 {
            last_emit = Instant::now();
            let _ = app.emit(EV_PROGRESS, serde_json::json!({ "name": name, "done": done, "total": total }));
        }
    }
    out.flush().map_err(io)?;
    drop(out);
    std::fs::rename(&part, dest).map_err(io)?;
    let _ = app.emit(EV_PROGRESS, serde_json::json!({ "name": name, "done": total, "total": total }));
    Ok(())
}

// ---------------------------------------------------------------------------
// Moteur
// ---------------------------------------------------------------------------

type Engine = tokio::sync::Mutex<Option<(String, Arc<WhisperContext>)>>;

/// Un seul modèle chargé, un seul bloc transcrit à la fois (les blocs d'une session restent dans l'ordre).
fn engine() -> &'static Engine {
    static E: OnceLock<Engine> = OnceLock::new();
    E.get_or_init(|| tokio::sync::Mutex::new(None))
}

static PENDING: AtomicU32 = AtomicU32::new(0);

fn run_whisper(ctx: &WhisperContext, samples: &[f32], prompt: &str) -> AppResult<String> {
    let err = |e: whisper_rs::WhisperError| AppError::other(format!("Moteur de dictée : {e}"));
    let mut state = ctx.create_state().map_err(err)?;
    let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    p.set_language(Some("fr"));
    if !prompt.is_empty() {
        p.set_initial_prompt(prompt);
    }
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8) as i32;
    p.set_n_threads(threads);
    p.set_print_progress(false);
    p.set_print_realtime(false);
    p.set_print_special(false);
    p.set_print_timestamps(false);
    state.full(p, samples).map_err(err)?;
    let n = state.full_n_segments().map_err(err)?;
    let mut text = String::new();
    for i in 0..n {
        text.push_str(&state.full_get_segment_text(i).map_err(err)?);
    }
    Ok(text.trim().to_string())
}

#[tauri::command]
pub fn recording_start(app: AppHandle, id: String) -> AppResult<()> {
    ensure_recording(&*st(&app).db()?, &id)
}

/// Transcrit un bloc (PCM 16 kHz mono 16 bits LE, base64). Acquitté seulement une fois le texte enregistré.
#[tauri::command]
pub async fn recording_chunk(app: AppHandle, id: String, seq: i64, pcm: String) -> AppResult<ChunkResult> {
    let state = st(&app);
    let (name, prompt) = {
        let conn = state.db()?;
        ensure_recording(&conn, &id)?;
        if !should_transcribe(&conn, &id, seq)? {
            return Ok(ChunkResult { text: String::new(), behind: PENDING.load(Ordering::SeqCst) });
        }
        let transcript: String = conn.query_row("SELECT transcript FROM recordings WHERE id = ?1", [&id], |r| r.get(0))?;
        let tail: String = transcript.chars().rev().take(200).collect::<Vec<_>>().into_iter().rev().collect();
        (settings::load(&conn)?.transcribe_model, tail)
    };
    let name = pick_model(&name, model_path(&app, "small")?.exists(), model_path(&app, "base")?.exists())
        .ok_or_else(|| AppError::other("Moteur de dictée non téléchargé : télécharge-le depuis la Bibliothèque."))?
        .to_string();
    let path = model_path(&app, &name)?;
    let samples = pcm_from_bytes(&b64_decode(&pcm).map_err(AppError::other)?).map_err(AppError::other)?;
    let audio_ms = samples.len() as u64 * 1000 / SAMPLE_RATE;

    let waiting = Waiting::new();
    let mut guard = engine().lock().await;
    drop(waiting);
    // Un renvoi du même bloc a pu être traité pendant l'attente.
    if !should_transcribe(&*state.db()?, &id, seq)? {
        return Ok(ChunkResult { text: String::new(), behind: PENDING.load(Ordering::SeqCst) });
    }
    if guard.as_ref().map(|(n, _)| n != &name).unwrap_or(true) {
        let p = path.to_string_lossy().to_string();
        let ctx = tokio::task::spawn_blocking(move || WhisperContext::new_with_params(&p, WhisperContextParameters::default()))
            .await
            .map_err(|e| AppError::other(e.to_string()))?
            .map_err(|e| AppError::other(format!("Chargement du moteur de dictée : {e}")))?;
        *guard = Some((name.clone(), Arc::new(ctx)));
    }
    let ctx = guard.as_ref().map(|(_, c)| c.clone()).expect("moteur chargé juste au-dessus");
    let started = Instant::now();
    // shortcut: un bloc de moins d'une demi-seconde (fin d'enregistrement) n'est pas transcrit, Whisper y invente du texte.
    let text = if audio_ms < 500 {
        String::new()
    } else {
        tokio::task::spawn_blocking(move || run_whisper(&ctx, &samples, &prompt)).await.map_err(|e| AppError::other(e.to_string()))??
    };
    let took_ms = started.elapsed().as_millis() as u64;
    append_chunk(&*state.db()?, &id, seq, &text)?;
    drop(guard);

    // Le PC ne suit pas le direct : bascule sur le modèle rapide pour la suite (et les prochaines fois).
    // Le réglage ne change qu'une fois « base » présent : la dictée continue avec « small » pendant le téléchargement.
    if seq < 2 && name == "small" && audio_ms >= 5_000 && too_slow(audio_ms, took_ms) {
        let app2 = app.clone();
        let id2 = id.clone();
        tauri::async_runtime::spawn(async move {
            if transcribe_model_download(app2.clone(), "base".into()).await.is_ok() {
                if let Ok(conn) = st(&app2).db() {
                    if let Ok(mut s) = settings::load(&conn) {
                        s.transcribe_model = "base".into();
                        let _ = settings::save(&conn, &s);
                    }
                }
                let _ = app2.emit(EV_DOWNGRADE, serde_json::json!({ "id": id2, "took_ms": took_ms, "audio_ms": audio_ms }));
            }
        });
    }
    let _ = app.emit(EV_TRANSCRIPT, serde_json::json!({ "id": id, "seq": seq, "text": text }));
    Ok(ChunkResult { text, behind: PENDING.load(Ordering::SeqCst) })
}

#[tauri::command]
pub fn recording_finish(app: AppHandle, id: String) -> AppResult<()> {
    st(&app).db()?.execute("UPDATE recordings SET status = 'done' WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn recording_get(app: AppHandle, id: String) -> AppResult<Option<Recording>> {
    get(&*st(&app).db()?, &id)
}

/// Transcriptions pas encore transformées en cours (les plus récentes d'abord).
#[tauri::command]
pub fn recording_list(app: AppHandle) -> AppResult<Vec<Recording>> {
    let conn = st(&app).db()?;
    let mut stmt = conn.prepare("SELECT id FROM recordings WHERE transcript <> '' ORDER BY created_at DESC")?;
    let ids = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(ids.iter().filter_map(|id| get(&conn, id).ok().flatten()).collect())
}

#[tauri::command]
pub fn recording_update(app: AppHandle, id: String, transcript: String) -> AppResult<()> {
    set_transcript(&*st(&app).db()?, &id, &transcript)
}

#[tauri::command]
pub fn recording_delete(app: AppHandle, id: String) -> AppResult<()> {
    st(&app).db()?.execute("DELETE FROM recordings WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c
    }

    #[test]
    fn chunk_idempotent() {
        let c = db();
        ensure_recording(&c, "r").unwrap();
        ensure_recording(&c, "r").unwrap();
        assert!(append_chunk(&c, "r", 0, "a").unwrap());
        assert!(!append_chunk(&c, "r", 0, "a").unwrap());
        assert!(append_chunk(&c, "r", 1, "b").unwrap());
        let r = get(&c, "r").unwrap().unwrap();
        assert_eq!(r.transcript, "a b");
        assert_eq!(r.last_seq, 1);
    }

    #[test]
    fn chunk_skips_seen_seq() {
        let c = db();
        ensure_recording(&c, "r").unwrap();
        assert!(should_transcribe(&c, "r", 0).unwrap());
        append_chunk(&c, "r", 0, "a").unwrap();
        assert!(!should_transcribe(&c, "r", 0).unwrap());
        assert!(should_transcribe(&c, "r", 1).unwrap());
        // Un bloc silencieux (texte vide) compte quand même comme reçu.
        append_chunk(&c, "r", 1, "").unwrap();
        assert!(!should_transcribe(&c, "r", 1).unwrap());
        assert_eq!(get(&c, "r").unwrap().unwrap().transcript, "a");
    }

    #[test]
    fn edited_transcript_survives() {
        let c = db();
        set_transcript(&c, "r", "texte corrigé").unwrap();
        assert_eq!(get(&c, "r").unwrap().unwrap().transcript, "texte corrigé");
    }

    /// Contrôle manuel : `cargo test whisper_smoke -- --ignored` avec un modèle dans CLAUDIO_WHISPER_MODEL.
    #[test]
    #[ignore]
    fn whisper_smoke() {
        let path = std::env::var("CLAUDIO_WHISPER_MODEL").expect("CLAUDIO_WHISPER_MODEL");
        let ctx = WhisperContext::new_with_params(&path, WhisperContextParameters::default()).unwrap();
        let silence = vec![0.0f32; 16_000 * 2];
        assert!(run_whisper(&ctx, &silence, "").is_ok());
    }
}
