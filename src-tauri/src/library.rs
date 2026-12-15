//! Bibliothèque de cours : arborescence (Année → UE → Chapitre), PDF importés et indexés
//! page par page en FTS5, fiches de cours.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::context_store::fts_query;
use crate::db::now_ms;
use crate::error::{AppError, AppResult};

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS folders (
    id          TEXT PRIMARY KEY,
    parent_id   TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'folder',   -- annee | ue | chapitre | folder
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pdfs (
    id          TEXT PRIMARY KEY,
    folder_id   TEXT REFERENCES folders(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    file_name   TEXT NOT NULL,
    path        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    pages       INTEGER NOT NULL DEFAULT 0,
    indexed     INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL
);

-- Texte des PDF, découpé page par page (numéro de page conservé pour les citations [p. X]).
CREATE VIRTUAL TABLE IF NOT EXISTS pdf_chunks USING fts5(
    content,
    pdf_id UNINDEXED,
    page UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS notes (
    id          TEXT PRIMARY KEY,
    folder_id   TEXT REFERENCES folders(id) ON DELETE SET NULL,
    pdf_id      TEXT REFERENCES pdfs(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    format      TEXT NOT NULL DEFAULT 'libre',    -- synthese | complet | pieges | libre
    content     TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- Flashcards avec état FSRS (state : 0 nouvelle, 1 apprentissage, 2 révision, 3 réapprentissage).
CREATE TABLE IF NOT EXISTS flashcards (
    id           TEXT PRIMARY KEY,
    folder_id    TEXT REFERENCES folders(id) ON DELETE SET NULL,
    pdf_id       TEXT REFERENCES pdfs(id) ON DELETE SET NULL,
    note_id      TEXT REFERENCES notes(id) ON DELETE SET NULL,
    kind         TEXT NOT NULL DEFAULT 'qa',      -- qa | cloze
    front        TEXT NOT NULL,
    back         TEXT NOT NULL DEFAULT '',
    page         INTEGER,
    state        INTEGER NOT NULL DEFAULT 0,
    due          INTEGER NOT NULL,
    stability    REAL NOT NULL DEFAULT 0,
    difficulty   REAL NOT NULL DEFAULT 0,
    reps         INTEGER NOT NULL DEFAULT 0,
    lapses       INTEGER NOT NULL DEFAULT 0,
    last_review  INTEGER,
    created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cards_due ON flashcards(due);

CREATE TABLE IF NOT EXISTS review_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id      TEXT NOT NULL,
    rating       INTEGER NOT NULL,
    state        INTEGER NOT NULL,
    reviewed_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_review_time ON review_log(reviewed_at);

CREATE TABLE IF NOT EXISTS quizzes (
    id          TEXT PRIMARY KEY,
    folder_id   TEXT REFERENCES folders(id) ON DELETE SET NULL,
    pdf_id      TEXT REFERENCES pdfs(id) ON DELETE SET NULL,
    kind        TEXT NOT NULL,                    -- qcm | cas
    title       TEXT NOT NULL,
    data_json   TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quiz_history (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id         TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    question_index  INTEGER NOT NULL,
    answer_json     TEXT NOT NULL,
    score           REAL NOT NULL,
    correct         INTEGER NOT NULL,
    created_at      INTEGER NOT NULL
);
"#;

// ---------------------------------------------------------------------------
// Dossiers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Folder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: String,
    pub position: i64,
}

pub fn list_folders(conn: &Connection) -> AppResult<Vec<Folder>> {
    let mut st = conn.prepare("SELECT id, parent_id, name, kind, position FROM folders ORDER BY position, name")?;
    let rows = st.query_map([], |r| {
        Ok(Folder { id: r.get(0)?, parent_id: r.get(1)?, name: r.get(2)?, kind: r.get(3)?, position: r.get(4)? })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn create_folder(conn: &Connection, id: &str, parent: Option<&str>, name: &str, kind: &str) -> AppResult<()> {
    let pos: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), 0) + 1 FROM folders WHERE parent_id IS ?1",
        params![parent],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO folders (id, parent_id, name, kind, position, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, parent, name, kind, pos, now_ms()],
    )?;
    Ok(())
}

pub fn rename_folder(conn: &Connection, id: &str, name: &str) -> AppResult<()> {
    conn.execute("UPDATE folders SET name = ?2 WHERE id = ?1", params![id, name])?;
    Ok(())
}

pub fn move_folder(conn: &Connection, id: &str, parent: Option<&str>) -> AppResult<()> {
    if parent == Some(id) {
        return Err(AppError::other("Un dossier ne peut pas se contenir lui-même."));
    }
    conn.execute("UPDATE folders SET parent_id = ?2 WHERE id = ?1", params![id, parent])?;
    Ok(())
}

/// Supprime le dossier et ses sous-dossiers ; les PDF, fiches et cartes qu'ils contenaient
/// ne sont pas effacés mais rangés dans « Non classés ».
pub fn delete_folder(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM folders WHERE id = ?1", params![id])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct PdfDoc {
    pub id: String,
    pub folder_id: Option<String>,
    pub title: String,
    pub file_name: String,
    pub size: i64,
    pub pages: i64,
    pub indexed: bool,
    pub created_at: i64,
}

const PDF_COLS: &str = "id, folder_id, title, file_name, size, pages, indexed, created_at";

fn pdf_from_row(r: &Row) -> rusqlite::Result<PdfDoc> {
    Ok(PdfDoc {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        title: r.get(2)?,
        file_name: r.get(3)?,
        size: r.get(4)?,
        pages: r.get(5)?,
        indexed: r.get(6)?,
        created_at: r.get(7)?,
    })
}

pub fn list_pdfs(conn: &Connection) -> AppResult<Vec<PdfDoc>> {
    let mut st = conn.prepare(&format!("SELECT {PDF_COLS} FROM pdfs ORDER BY title"))?;
    let rows = st.query_map([], pdf_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_pdf(conn: &Connection, id: &str) -> AppResult<Option<PdfDoc>> {
    Ok(conn
        .query_row(&format!("SELECT {PDF_COLS} FROM pdfs WHERE id = ?1"), params![id], pdf_from_row)
        .optional()?)
}

pub fn pdf_path(conn: &Connection, id: &str) -> AppResult<PathBuf> {
    let p: Option<String> = conn.query_row("SELECT path FROM pdfs WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
    p.map(PathBuf::from).ok_or_else(|| AppError::other("PDF introuvable."))
}

fn title_from_file(name: &str) -> String {
    let stem = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    stem.replace(['_', '-'], " ").trim().to_string()
}

/// Copie le PDF dans le dossier de données de l'app (`pdfs/<id>.pdf`) et l'enregistre.
pub fn import_pdf(conn: &Connection, pdf_dir: &Path, id: &str, file_name: &str, bytes: &[u8], folder: Option<&str>) -> AppResult<PdfDoc> {
    if !bytes.starts_with(b"%PDF") {
        return Err(AppError::other(format!("« {file_name} » n'est pas un PDF valide.")));
    }
    std::fs::create_dir_all(pdf_dir).map_err(|e| AppError::other(format!("dossier pdfs : {e}")))?;
    let dest = pdf_dir.join(format!("{id}.pdf"));
    std::fs::write(&dest, bytes).map_err(|e| AppError::other(format!("copie du PDF : {e}")))?;
    conn.execute(
        "INSERT INTO pdfs (id, folder_id, title, file_name, path, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, folder, title_from_file(file_name), file_name, dest.display().to_string(), bytes.len() as i64, now_ms()],
    )?;
    get_pdf(conn, id)?.ok_or_else(|| AppError::other("import du PDF"))
}

pub fn update_pdf(conn: &Connection, id: &str, title: Option<&str>, folder: Option<Option<&str>>) -> AppResult<()> {
    if let Some(t) = title {
        conn.execute("UPDATE pdfs SET title = ?2 WHERE id = ?1", params![id, t])?;
    }
    if let Some(f) = folder {
        conn.execute("UPDATE pdfs SET folder_id = ?2 WHERE id = ?1", params![id, f])?;
    }
    Ok(())
}

pub fn delete_pdf(conn: &Connection, id: &str) -> AppResult<()> {
    if let Ok(path) = pdf_path(conn, id) {
        let _ = std::fs::remove_file(path);
    }
    conn.execute("DELETE FROM pdf_chunks WHERE pdf_id = ?1", params![id])?;
    conn.execute("DELETE FROM pdf_highlights WHERE pdf_id = ?1", params![id])?;
    conn.execute("DELETE FROM pdfs WHERE id = ?1", params![id])?;
    Ok(())
}

/// Indexe le texte extrait (une chaîne par page, page 1 en premier).
/// Les pages longues sont découpées en morceaux d'environ 1 500 caractères, tous rattachés à leur page.
pub fn index_pages(conn: &Connection, pdf_id: &str, pages: &[String]) -> AppResult<usize> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM pdf_chunks WHERE pdf_id = ?1", params![pdf_id])?;
    let mut count = 0;
    {
        let mut st = tx.prepare("INSERT INTO pdf_chunks (content, pdf_id, page) VALUES (?1, ?2, ?3)")?;
        for (i, text) in pages.iter().enumerate() {
            let clean = normalize_page(text);
            if clean.trim().is_empty() {
                continue;
            }
            for piece in split_page(&clean, 1500) {
                st.execute(params![piece, pdf_id, (i + 1) as i64])?;
                count += 1;
            }
        }
    }
    tx.execute(
        "UPDATE pdfs SET pages = ?2, indexed = 1 WHERE id = ?1",
        params![pdf_id, pages.len() as i64],
    )?;
    tx.commit()?;
    Ok(count)
}

fn normalize_page(text: &str) -> String {
    // Espaces multiples et césures de fin de ligne (« hypo-\nkaliémie »).
    let joined = text.replace("-\n", "");
    let mut out = String::with_capacity(joined.len());
    let mut prev_space = false;
    for c in joined.chars() {
        if c == ' ' || c == '\t' {
            if !prev_space {
                out.push(' ');
            }
            prev_space = true;
        } else {
            out.push(c);
            prev_space = false;
        }
    }
    out
}

fn split_page(text: &str, max: usize) -> Vec<String> {
    if text.len() <= max {
        return vec![text.to_string()];
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    for sentence in text.split_inclusive(['.', '\n']) {
        if cur.len() + sentence.len() > max && !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
        cur.push_str(sentence);
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub struct PdfHit {
    pub page: i64,
    pub text: String,
}

/// Recherche plein texte dans un PDF (barre de recherche du lecteur) : page + extrait surligné.
pub fn search_pdf(conn: &Connection, pdf_id: &str, query: &str) -> AppResult<Vec<PdfHit>> {
    let Some(q) = fts_query(query) else { return Ok(Vec::new()) };
    let mut st = conn.prepare(
        "SELECT page, snippet(pdf_chunks, 0, '«', '»', '…', 14) FROM pdf_chunks
         WHERE pdf_chunks MATCH ?1 AND pdf_id = ?2 ORDER BY bm25(pdf_chunks) LIMIT 30",
    )?;
    let rows = st.query_map(params![q, pdf_id], |r| Ok(PdfHit { page: r.get(0)?, text: r.get(1)? }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Extraits les plus pertinents pour une question (Top-K BM25), remis dans l'ordre des pages.
/// Sans mot-clé exploitable, on retombe sur les premières pages.
pub fn retrieve(conn: &Connection, pdf_id: &str, question: &str, k: usize, max_chars: usize) -> AppResult<Vec<PdfHit>> {
    let mut hits = Vec::new();
    if let Some(q) = fts_query(question) {
        let mut st = conn.prepare(
            "SELECT page, content FROM pdf_chunks WHERE pdf_chunks MATCH ?1 AND pdf_id = ?2
             ORDER BY bm25(pdf_chunks) LIMIT ?3",
        )?;
        let rows = st.query_map(params![q, pdf_id, k as i64], |r| Ok(PdfHit { page: r.get(0)?, text: r.get(1)? }))?;
        for r in rows {
            hits.push(r?);
        }
    }
    if hits.is_empty() {
        let mut st = conn.prepare("SELECT page, content FROM pdf_chunks WHERE pdf_id = ?1 ORDER BY page, rowid LIMIT ?2")?;
        let rows = st.query_map(params![pdf_id, k as i64], |r| Ok(PdfHit { page: r.get(0)?, text: r.get(1)? }))?;
        for r in rows {
            hits.push(r?);
        }
    }
    let mut total = 0;
    hits.retain(|h| {
        total += h.text.len();
        total <= max_chars
    });
    hits.sort_by_key(|h| h.page);
    Ok(hits)
}

/// Texte complet d'une plage de pages (génération de fiches, cartes et QCM).
pub fn pages_text(conn: &Connection, pdf_id: &str, from: Option<i64>, to: Option<i64>, max_chars: usize) -> AppResult<(String, i64)> {
    let mut st = conn.prepare(
        "SELECT page, content FROM pdf_chunks WHERE pdf_id = ?1 AND page >= ?2 AND page <= ?3 ORDER BY page, rowid",
    )?;
    let rows = st.query_map(params![pdf_id, from.unwrap_or(1), to.unwrap_or(i64::MAX)], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out = String::new();
    let mut last_page = 0;
    let mut pages = 0;
    for row in rows {
        let (page, text) = row?;
        if page != last_page {
            if out.len() > max_chars {
                out.push_str("\n\n[… suite du document tronquée pour respecter la taille de contexte …]");
                break;
            }
            out.push_str(&format!("\n\n--- [p. {page}] ---\n"));
            last_page = page;
            pages += 1;
        }
        out.push_str(&text);
    }
    Ok((out, pages))
}

pub fn format_hits(hits: &[PdfHit], title: &str) -> String {
    let mut s = format!("<extraits_polycopie titre=\"{title}\">\n");
    for h in hits {
        s.push_str(&format!("\n[p. {}]\n{}\n", h.page, h.text.trim()));
    }
    s.push_str("</extraits_polycopie>");
    s
}

// ---------------------------------------------------------------------------
// Fiches de cours
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Note {
    pub id: String,
    pub folder_id: Option<String>,
    pub pdf_id: Option<String>,
    pub title: String,
    pub format: String,
    pub content: String,
    pub created_at: i64,
    pub updated_at: i64,
}

const NOTE_COLS: &str = "id, folder_id, pdf_id, title, format, content, created_at, updated_at";

fn note_from_row(r: &Row) -> rusqlite::Result<Note> {
    Ok(Note {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        pdf_id: r.get(2)?,
        title: r.get(3)?,
        format: r.get(4)?,
        content: r.get(5)?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
    })
}

/// Liste sans le contenu (allégée) pour l'arborescence.
pub fn list_notes(conn: &Connection) -> AppResult<Vec<Note>> {
    let mut st = conn.prepare(
        "SELECT id, folder_id, pdf_id, title, format, '' AS content, created_at, updated_at FROM notes ORDER BY title",
    )?;
    let rows = st.query_map([], note_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_note(conn: &Connection, id: &str) -> AppResult<Option<Note>> {
    Ok(conn
        .query_row(&format!("SELECT {NOTE_COLS} FROM notes WHERE id = ?1"), params![id], note_from_row)
        .optional()?)
}

#[derive(Debug, Deserialize)]
pub struct NoteInput {
    pub id: String,
    pub folder_id: Option<String>,
    pub pdf_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub format: Option<String>,
    pub content: String,
}

pub fn upsert_note(conn: &Connection, n: &NoteInput) -> AppResult<Note> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO notes (id, folder_id, pdf_id, title, format, content, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, content = excluded.content,
            folder_id = excluded.folder_id, pdf_id = excluded.pdf_id, updated_at = excluded.updated_at",
        params![n.id, n.folder_id, n.pdf_id, n.title, n.format.as_deref().unwrap_or("libre"), n.content, now],
    )?;
    get_note(conn, &n.id)?.ok_or_else(|| AppError::other("fiche introuvable"))
}

pub fn delete_note(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn append_to_note(conn: &Connection, id: &str, text: &str) -> AppResult<Note> {
    conn.execute(
        "UPDATE notes SET content = content || ?2, updated_at = ?3 WHERE id = ?1",
        params![id, text, now_ms()],
    )?;
    get_note(conn, id)?.ok_or_else(|| AppError::other("fiche introuvable"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_keeps_everything() {
        let text = "Phrase un. ".repeat(400);
        let parts = split_page(&text, 1500);
        assert!(parts.len() > 2);
        assert_eq!(parts.concat(), text);
        assert!(parts.iter().all(|p| p.len() <= 1500 + 20));
    }
}
