//! Historique local (SQLite) : conversations, échanges, documents hors-contexte (FTS5),
//! consommation de tokens et économies réalisées.
//! Un échange = un prompt utilisateur + la réponse de Claude + celle de Gemini + la fusion.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS chats (
    id             TEXT PRIMARY KEY,
    title          TEXT NOT NULL,
    caveman        INTEGER NOT NULL DEFAULT 0,
    ponytail       INTEGER NOT NULL DEFAULT 0,
    auto_fuse      INTEGER NOT NULL DEFAULT 1,
    heavy          INTEGER NOT NULL DEFAULT 0,
    folder_id      TEXT,
    pdf_id         TEXT,
    note_id        TEXT,
    summary        TEXT,
    summary_upto   INTEGER NOT NULL DEFAULT 0,  -- created_at du dernier échange résumé
    summary_count  INTEGER NOT NULL DEFAULT 0,  -- nombre d'échanges résumés au total
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS exchanges (
    id              TEXT PRIMARY KEY,
    chat_id         TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    prompt          TEXT NOT NULL,              -- texte tapé (affiché)
    context_prompt  TEXT NOT NULL DEFAULT '',   -- version envoyée/rejouée dans l'historique (compressée)
    input_json      TEXT NOT NULL DEFAULT '{}', -- pièces jointes, compression (affichage)
    raw_json        TEXT,                       -- entrée brute, pour « Renvoyer en brut »
    claude_model    TEXT NOT NULL DEFAULT '',
    gemini_model    TEXT NOT NULL DEFAULT '',
    synthesizer     TEXT NOT NULL DEFAULT '',
    claude_text     TEXT NOT NULL DEFAULT '',
    claude_error    TEXT,
    gemini_text     TEXT NOT NULL DEFAULT '',
    gemini_error    TEXT,
    fusion_text     TEXT NOT NULL DEFAULT '',
    fusion_error    TEXT,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exchanges_chat ON exchanges(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chats_updated ON chats(updated_at DESC);

-- Documents hors-contexte et leur index plein texte FTS5 (inclus dans rusqlite « bundled »).
CREATE TABLE IF NOT EXISTS context_docs (
    id          TEXT PRIMARY KEY,
    chat_id     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    chars       INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS context_chunks USING fts5(
    content,
    doc_id UNINDEXED,
    chat_id UNINDEXED,
    ord UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
);

-- Un enregistrement par appel API (usage exact renvoyé par le fournisseur).
CREATE TABLE IF NOT EXISTS usage_events (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id          TEXT NOT NULL,
    exchange_id      TEXT,
    role             TEXT NOT NULL,   -- claude | gemini | fusion | title | compact | cache
    provider         TEXT NOT NULL,
    model            TEXT NOT NULL,
    input_tokens     INTEGER NOT NULL,
    cache_read       INTEGER NOT NULL,
    cache_write      INTEGER NOT NULL,
    output_tokens    INTEGER NOT NULL,
    cost_usd         REAL NOT NULL,
    cache_saved_usd  REAL NOT NULL,
    created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_chat ON usage_events(chat_id);

-- Économies hors cache : compresseur (rtk), stockage hors-contexte (fts), compaction (compact).
CREATE TABLE IF NOT EXISTS savings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id     TEXT NOT NULL,
    exchange_id TEXT,
    kind        TEXT NOT NULL,
    tokens      INTEGER NOT NULL,
    usd         REAL NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_savings_chat ON savings(chat_id);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(SCHEMA)?;
    // Migrations douces pour une base créée par une version précédente.
    for (table, col, def) in [
        ("chats", "heavy", "INTEGER NOT NULL DEFAULT 0"),
        ("chats", "folder_id", "TEXT"),
        ("chats", "pdf_id", "TEXT"),
        ("chats", "note_id", "TEXT"),
        ("exchanges", "images_json", "TEXT"),
    ] {
        add_column_if_missing(&conn, table, col, def)?;
    }
    conn.execute_batch(crate::library::SCHEMA)?;
    conn.execute_batch(crate::exercises::SCHEMA)?;
    conn.execute_batch(crate::highlights::SCHEMA)?;
    conn.execute_batch(crate::planner::SCHEMA)?;
    conn.execute_batch(crate::transcribe::SCHEMA)?;
    conn.execute_batch(crate::course::SCHEMA)?;
    Ok(conn)
}

fn add_column_if_missing(conn: &Connection, table: &str, col: &str, def: &str) -> rusqlite::Result<()> {
    let exists: bool = conn
        .prepare(&format!("SELECT 1 FROM pragma_table_info('{table}') WHERE name = ?1"))?
        .exists([col])?;
    if !exists {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {def}"))?;
    }
    Ok(())
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// Les trois « voix » d'un échange.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Claude,
    Gemini,
    Fusion,
}

// ---------- Chats ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatFlags {
    pub caveman: bool,
    pub ponytail: bool,
    pub auto_fuse: bool,
    /// Mode Raisonnement Lourd : Claude passe sur le modèle « lourd » (Opus).
    #[serde(default)]
    pub heavy: bool,
}

/// Document auquel une conversation est rattachée (chat contextuel de l'Atelier).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ChatLink {
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub pdf_id: Option<String>,
    #[serde(default)]
    pub note_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatSummary {
    pub id: String,
    pub title: String,
    pub caveman: bool,
    pub ponytail: bool,
    pub auto_fuse: bool,
    pub heavy: bool,
    pub folder_id: Option<String>,
    pub pdf_id: Option<String>,
    pub note_id: Option<String>,
    pub summary: Option<String>,
    pub summary_upto: i64,
    pub summary_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

const CHAT_COLS: &str = "id, title, caveman, ponytail, auto_fuse, heavy, folder_id, pdf_id, note_id,
    summary, summary_upto, summary_count, created_at, updated_at";

fn chat_from_row(r: &Row) -> rusqlite::Result<ChatSummary> {
    Ok(ChatSummary {
        id: r.get(0)?,
        title: r.get(1)?,
        caveman: r.get(2)?,
        ponytail: r.get(3)?,
        auto_fuse: r.get(4)?,
        heavy: r.get(5)?,
        folder_id: r.get(6)?,
        pdf_id: r.get(7)?,
        note_id: r.get(8)?,
        summary: r.get(9)?,
        summary_upto: r.get(10)?,
        summary_count: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

pub fn list_chats(conn: &Connection) -> AppResult<Vec<ChatSummary>> {
    let mut st = conn.prepare(&format!("SELECT {CHAT_COLS} FROM chats ORDER BY updated_at DESC"))?;
    let rows = st.query_map([], chat_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_chat(conn: &Connection, id: &str) -> AppResult<Option<ChatSummary>> {
    Ok(conn
        .query_row(&format!("SELECT {CHAT_COLS} FROM chats WHERE id = ?1"), params![id], chat_from_row)
        .optional()?)
}

/// Crée la conversation si besoin ; sinon met à jour sa date et ses toggles.
pub fn upsert_chat(conn: &Connection, id: &str, title: &str, f: &ChatFlags, link: &ChatLink) -> AppResult<()> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO chats (id, title, caveman, ponytail, auto_fuse, heavy, folder_id, pdf_id, note_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at,
            caveman = excluded.caveman, ponytail = excluded.ponytail, auto_fuse = excluded.auto_fuse, heavy = excluded.heavy",
        params![id, title, f.caveman, f.ponytail, f.auto_fuse, f.heavy, link.folder_id, link.pdf_id, link.note_id, now],
    )?;
    Ok(())
}

pub fn set_chat_flags(conn: &Connection, id: &str, f: &ChatFlags) -> AppResult<()> {
    conn.execute(
        "UPDATE chats SET caveman = ?2, ponytail = ?3, auto_fuse = ?4, heavy = ?5 WHERE id = ?1",
        params![id, f.caveman, f.ponytail, f.auto_fuse, f.heavy],
    )?;
    Ok(())
}

pub fn rename_chat(conn: &Connection, id: &str, title: &str) -> AppResult<()> {
    conn.execute("UPDATE chats SET title = ?2 WHERE id = ?1", params![id, title])?;
    Ok(())
}

pub fn delete_chat(conn: &Connection, id: &str) -> AppResult<()> {
    crate::context_store::delete_for_chat(conn, id)?;
    conn.execute("DELETE FROM usage_events WHERE chat_id = ?1", params![id])?;
    conn.execute("DELETE FROM savings WHERE chat_id = ?1", params![id])?;
    conn.execute("DELETE FROM chats WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn set_summary(conn: &Connection, id: &str, summary: &str, upto: i64, added: i64) -> AppResult<()> {
    conn.execute(
        "UPDATE chats SET summary = ?2, summary_upto = ?3, summary_count = summary_count + ?4 WHERE id = ?1",
        params![id, summary, upto, added],
    )?;
    Ok(())
}

// ---------- Échanges ----------

/// Métadonnées d'entrée affichées sur la bulle utilisateur.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct InputInfo {
    #[serde(default)]
    pub attachments: Vec<AttachmentInfo>,
    /// Compression appliquée au texte tapé lui-même (gros collage non converti en pièce jointe).
    #[serde(default)]
    pub text_compression: Option<CompressionInfo>,
    #[serde(default)]
    pub has_raw: bool,
    /// Images jointes (captures de zone), en data URL pour l'affichage.
    #[serde(default)]
    pub images: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentInfo {
    pub name: String,
    pub chars: usize,
    /// Stocké hors-contexte (FTS5) au lieu d'être inclus en entier.
    pub offcontext: bool,
    pub compression: Option<CompressionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompressionInfo {
    pub kind: String,
    pub label: String,
    pub original_chars: usize,
    pub compressed_chars: usize,
    pub saved_pct: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExchangeRecord {
    pub id: String,
    pub chat_id: String,
    pub prompt: String,
    #[serde(skip)]
    pub context_prompt: String,
    pub input: InputInfo,
    pub claude_model: String,
    pub gemini_model: String,
    pub synthesizer: String,
    pub claude_text: String,
    pub claude_error: Option<String>,
    pub gemini_text: String,
    pub gemini_error: Option<String>,
    pub fusion_text: String,
    pub fusion_error: Option<String>,
    pub created_at: i64,
}

const EXCHANGE_COLS: &str = "id, chat_id, prompt, context_prompt, input_json, claude_model, gemini_model, synthesizer,
    claude_text, claude_error, gemini_text, gemini_error, fusion_text, fusion_error, created_at";

fn exchange_from_row(r: &Row) -> rusqlite::Result<ExchangeRecord> {
    let input_json: String = r.get(4)?;
    Ok(ExchangeRecord {
        id: r.get(0)?,
        chat_id: r.get(1)?,
        prompt: r.get(2)?,
        context_prompt: r.get(3)?,
        input: serde_json::from_str(&input_json).unwrap_or_default(),
        claude_model: r.get(5)?,
        gemini_model: r.get(6)?,
        synthesizer: r.get(7)?,
        claude_text: r.get(8)?,
        claude_error: r.get(9)?,
        gemini_text: r.get(10)?,
        gemini_error: r.get(11)?,
        fusion_text: r.get(12)?,
        fusion_error: r.get(13)?,
        created_at: r.get(14)?,
    })
}

pub struct NewExchange<'a> {
    pub id: &'a str,
    pub chat_id: &'a str,
    pub prompt: &'a str,
    pub context_prompt: &'a str,
    pub input: &'a InputInfo,
    pub raw_json: Option<&'a str>,
    pub images_json: Option<&'a str>,
    pub claude_model: &'a str,
    pub gemini_model: &'a str,
}

pub fn insert_exchange(conn: &Connection, e: &NewExchange) -> AppResult<()> {
    conn.execute(
        "INSERT INTO exchanges (id, chat_id, prompt, context_prompt, input_json, raw_json, images_json, claude_model, gemini_model, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            e.id,
            e.chat_id,
            e.prompt,
            e.context_prompt,
            serde_json::to_string(e.input)?,
            e.raw_json,
            e.images_json,
            e.claude_model,
            e.gemini_model,
            now_ms()
        ],
    )?;
    Ok(())
}

pub fn get_exchanges(conn: &Connection, chat_id: &str) -> AppResult<Vec<ExchangeRecord>> {
    let sql = format!("SELECT {EXCHANGE_COLS} FROM exchanges WHERE chat_id = ?1 ORDER BY created_at ASC");
    let mut st = conn.prepare(&sql)?;
    let rows = st.query_map(params![chat_id], exchange_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_exchange(conn: &Connection, id: &str) -> AppResult<Option<ExchangeRecord>> {
    let sql = format!("SELECT {EXCHANGE_COLS} FROM exchanges WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], exchange_from_row).optional()?)
}

pub fn get_raw_json(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    Ok(conn
        .query_row("SELECT raw_json FROM exchanges WHERE id = ?1", params![id], |r| r.get::<_, Option<String>>(0))
        .optional()?
        .flatten())
}

pub fn update_source(conn: &Connection, id: &str, source: Source, text: &str, error: Option<&str>) -> AppResult<()> {
    // Noms de colonnes figés (pas d'entrée utilisateur) : pas de risque d'injection.
    let (t, e) = match source {
        Source::Claude => ("claude_text", "claude_error"),
        Source::Gemini => ("gemini_text", "gemini_error"),
        Source::Fusion => ("fusion_text", "fusion_error"),
    };
    conn.execute(
        &format!("UPDATE exchanges SET {t} = ?2, {e} = ?3 WHERE id = ?1"),
        params![id, text, error],
    )?;
    Ok(())
}

pub fn set_synthesizer(conn: &Connection, id: &str, label: &str) -> AppResult<()> {
    conn.execute("UPDATE exchanges SET synthesizer = ?2 WHERE id = ?1", params![id, label])?;
    Ok(())
}

pub fn count_exchanges(conn: &Connection, chat_id: &str) -> AppResult<i64> {
    Ok(conn.query_row("SELECT COUNT(*) FROM exchanges WHERE chat_id = ?1", params![chat_id], |r| r.get(0))?)
}

// ---------- Usage & économies ----------

pub struct UsageRow<'a> {
    pub chat_id: &'a str,
    pub exchange_id: Option<&'a str>,
    pub role: &'a str,
    pub provider: &'a str,
    pub model: &'a str,
    pub usage: crate::providers::Usage,
    pub cost_usd: f64,
    pub cache_saved_usd: f64,
}

pub fn insert_usage(conn: &Connection, u: &UsageRow) -> AppResult<()> {
    conn.execute(
        "INSERT INTO usage_events (chat_id, exchange_id, role, provider, model, input_tokens, cache_read,
            cache_write, output_tokens, cost_usd, cache_saved_usd, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            u.chat_id,
            u.exchange_id,
            u.role,
            u.provider,
            u.model,
            u.usage.input as i64,
            u.usage.cache_read as i64,
            u.usage.cache_write as i64,
            u.usage.output as i64,
            u.cost_usd,
            u.cache_saved_usd,
            now_ms()
        ],
    )?;
    Ok(())
}

pub fn insert_saving(conn: &Connection, chat_id: &str, exchange_id: Option<&str>, kind: &str, tokens: u64, usd: f64) -> AppResult<()> {
    if tokens == 0 {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO savings (chat_id, exchange_id, kind, tokens, usd, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![chat_id, exchange_id, kind, tokens as i64, usd, now_ms()],
    )?;
    Ok(())
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ChatStats {
    pub input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub cost_usd: f64,
    pub calls: i64,
    pub saved_cache_tokens: i64,
    pub saved_cache_usd: f64,
    pub saved_rtk_tokens: i64,
    pub saved_fts_tokens: i64,
    pub saved_compact_tokens: i64,
    pub saved_other_usd: f64,
}

/// Statistiques toutes conversations confondues (tableau de bord).
pub fn global_stats(conn: &Connection) -> AppResult<ChatStats> {
    chat_stats_where(conn, "1 = 1", &[])
}

pub fn chat_stats(conn: &Connection, chat_id: &str) -> AppResult<ChatStats> {
    chat_stats_where(conn, "chat_id = ?1", &[&chat_id])
}

fn chat_stats_where(conn: &Connection, cond: &str, args: &[&dyn rusqlite::ToSql]) -> AppResult<ChatStats> {
    let mut s = conn.query_row(
        &format!("SELECT COALESCE(SUM(input_tokens),0), COALESCE(SUM(cache_read),0), COALESCE(SUM(cache_write),0),
                COALESCE(SUM(output_tokens),0), COALESCE(SUM(cost_usd),0), COUNT(*), COALESCE(SUM(cache_saved_usd),0)
         FROM usage_events WHERE {cond}"),
        args,
        |r| {
            Ok(ChatStats {
                input_tokens: r.get(0)?,
                cache_read_tokens: r.get(1)?,
                cache_write_tokens: r.get(2)?,
                output_tokens: r.get(3)?,
                cost_usd: r.get(4)?,
                calls: r.get(5)?,
                saved_cache_tokens: r.get(1)?,
                saved_cache_usd: r.get(6)?,
                ..Default::default()
            })
        },
    )?;
    let mut st = conn.prepare(&format!("SELECT kind, SUM(tokens), SUM(usd) FROM savings WHERE {cond} GROUP BY kind"))?;
    let rows = st.query_map(args, |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, f64>(2)?)))?;
    for row in rows {
        let (kind, tokens, usd) = row?;
        match kind.as_str() {
            "rtk" => s.saved_rtk_tokens = tokens,
            "fts" => s.saved_fts_tokens = tokens,
            "compact" => s.saved_compact_tokens = tokens,
            _ => {}
        }
        s.saved_other_usd += usd;
    }
    Ok(s)
}
