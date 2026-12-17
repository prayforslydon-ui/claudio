//! Cours vivants : texte Markdown d'un cours créé par Claudio (photos, enregistrement), gardé par versions.
//! L'IA n'y écrit jamais directement : elle propose des opérations (insérer après un bloc, remplacer un bloc),
//! que l'on applique ici. Le reste du cours reste donc intact par construction.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::now_ms;
use crate::error::{AppError, AppResult};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS course_versions (
    pdf_id     TEXT NOT NULL,
    n          INTEGER NOT NULL,
    markdown   TEXT NOT NULL,
    label      TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (pdf_id, n)
);";

// ---------------------------------------------------------------------------
// Blocs
// ---------------------------------------------------------------------------

enum Fence {
    Code(String),
    Directive,
    Math,
}

/// Découpe un cours en blocs : séparés par des lignes vides, un titre est toujours seul.
/// Un bloc de code, un bloc `:::nom … :::` ou `$$ … $$` reste entier, même avec des lignes vides dedans.
pub fn split_blocks(md: &str) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut cur: Vec<&str> = Vec::new();
    let mut fence: Option<Fence> = None;
    let flush = |cur: &mut Vec<&str>, blocks: &mut Vec<String>| {
        let text = cur.join("\n");
        if !text.trim().is_empty() {
            blocks.push(text.trim_end().to_string());
        }
        cur.clear();
    };
    for line in md.lines() {
        let t = line.trim_start();
        if let Some(f) = &fence {
            cur.push(line);
            let closes = match f {
                Fence::Code(marker) => t.starts_with(marker.as_str()),
                Fence::Directive => t.trim_end() == ":::",
                Fence::Math => t.trim_end().ends_with("$$"),
            };
            if closes {
                fence = None;
                flush(&mut cur, &mut blocks);
            }
            continue;
        }
        if t.trim().is_empty() {
            flush(&mut cur, &mut blocks);
        } else if t.starts_with("```") || t.starts_with("~~~") {
            flush(&mut cur, &mut blocks);
            fence = Some(Fence::Code(t[..3].to_string()));
            cur.push(line);
        } else if t.starts_with(":::") && t.trim_end().len() > 3 {
            flush(&mut cur, &mut blocks);
            fence = Some(Fence::Directive);
            cur.push(line);
        } else if t.starts_with("$$") && !t[2..].contains("$$") {
            flush(&mut cur, &mut blocks);
            fence = Some(Fence::Math);
            cur.push(line);
        } else if is_heading(t) {
            flush(&mut cur, &mut blocks);
            blocks.push(line.trim_end().to_string());
        } else {
            cur.push(line);
        }
    }
    flush(&mut cur, &mut blocks);
    blocks
}

fn is_heading(t: &str) -> bool {
    let hashes = t.chars().take_while(|&c| c == '#').count();
    (1..=6).contains(&hashes) && t[hashes..].starts_with(' ')
}

/// Cours numéroté pour l'IA : « [1] … », « [2] … ».
pub fn numbered(blocks: &[String]) -> String {
    blocks.iter().enumerate().map(|(i, b)| format!("[{}]\n{b}", i + 1)).collect::<Vec<_>>().join("\n\n")
}

/// Contenu venu de l'IA : encadré « AJOUT IA ». Les blocs `:::` internes perdent leur cadre (pas d'imbrication).
pub fn wrap_ai(md: &str) -> String {
    let t = md.trim();
    if t.starts_with(":::ajout") {
        return t.to_string();
    }
    let inner: Vec<&str> = t.lines().filter(|l| !l.trim_start().starts_with(":::")).collect();
    format!(":::ajout\n{}\n:::", inner.join("\n").trim())
}

// ---------------------------------------------------------------------------
// Opérations proposées par l'IA
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct Op {
    pub op: String,
    #[serde(default)]
    pub block: usize,
    #[serde(default)]
    pub markdown: String,
}

/// Un changement, pour l'aperçu : `context` est le bloc qui précède, pour situer.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Change {
    pub kind: &'static str,
    pub before: Option<String>,
    pub after: String,
    pub context: Option<String>,
}

/// Applique les opérations au cours découpé (`block` : 0 = tout au début, sinon numéro 1…n).
/// Renvoie le nouveau cours et la liste des changements. Toute opération invalide annule tout.
pub fn apply_ops(blocks: &[String], ops: &[Op], ai: bool) -> AppResult<(String, Vec<Change>)> {
    let n = blocks.len();
    let mut inserts: Vec<Vec<String>> = vec![Vec::new(); n + 1];
    let mut replaces: Vec<Option<String>> = vec![None; n + 1];
    let mark = |md: &str| if ai { wrap_ai(md) } else { md.trim().to_string() };
    for op in ops {
        if op.block > n {
            return Err(AppError::other(format!("L'IA a visé un passage qui n'existe pas (bloc {}).", op.block)));
        }
        let md = op.markdown.trim();
        match op.op.as_str() {
            "insert_after" => {
                if !md.is_empty() {
                    inserts[op.block].push(mark(md));
                }
            }
            "replace" => {
                if op.block == 0 {
                    return Err(AppError::other("L'IA a proposé un remplacement invalide."));
                }
                if replaces[op.block].is_some() {
                    return Err(AppError::other("L'IA a proposé deux remplacements pour le même passage."));
                }
                if !md.is_empty() {
                    replaces[op.block] = Some(mark(md));
                }
            }
            other => return Err(AppError::other(format!("Opération inconnue proposée par l'IA : « {other} »."))),
        }
    }

    let mut out: Vec<String> = Vec::new();
    let mut changes = Vec::new();
    let mut push_inserts = |at: usize, out: &mut Vec<String>, changes: &mut Vec<Change>| {
        if inserts[at].is_empty() {
            return;
        }
        let context = out.last().cloned();
        let added = std::mem::take(&mut inserts[at]);
        changes.push(Change { kind: "insert", before: None, after: added.join("\n\n"), context });
        out.extend(added);
    };
    push_inserts(0, &mut out, &mut changes);
    for i in 1..=n {
        let original = &blocks[i - 1];
        match replaces[i].take() {
            Some(new) if new.trim() != original.trim() => {
                changes.push(Change { kind: "replace", before: Some(original.clone()), after: new.clone(), context: out.last().cloned() });
                out.push(new);
            }
            _ => out.push(original.clone()),
        }
        push_inserts(i, &mut out, &mut changes);
    }
    if changes.is_empty() {
        return Err(AppError::other("L'IA n'a rien trouvé à ajouter : tout est peut-être déjà dans le cours."));
    }
    Ok((out.join("\n\n"), changes))
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct VersionInfo {
    pub n: i64,
    pub label: String,
    pub created_at: i64,
}

pub fn latest(conn: &Connection, pdf_id: &str) -> AppResult<Option<(i64, String)>> {
    Ok(conn
        .query_row("SELECT n, markdown FROM course_versions WHERE pdf_id = ?1 ORDER BY n DESC LIMIT 1", params![pdf_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?)
}

/// Versions d'un cours, la plus récente d'abord.
pub fn versions(conn: &Connection, pdf_id: &str) -> AppResult<Vec<VersionInfo>> {
    let mut st = conn.prepare("SELECT n, label, created_at FROM course_versions WHERE pdf_id = ?1 ORDER BY n DESC")?;
    let rows = st.query_map(params![pdf_id], |r| Ok(VersionInfo { n: r.get(0)?, label: r.get(1)?, created_at: r.get(2)? }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn version(conn: &Connection, pdf_id: &str, n: i64) -> AppResult<Option<String>> {
    Ok(conn.query_row("SELECT markdown FROM course_versions WHERE pdf_id = ?1 AND n = ?2", params![pdf_id, n], |r| r.get(0)).optional()?)
}

/// Vérifie que `base_n` est toujours la dernière version (0 : aucune version encore).
pub fn check_base(conn: &Connection, pdf_id: &str, base_n: i64) -> AppResult<()> {
    let current = latest(conn, pdf_id)?.map(|(n, _)| n).unwrap_or(0);
    if current != base_n {
        return Err(AppError::other("Le cours a été modifié entre-temps (sur un autre appareil ?). Recommence depuis la dernière version."));
    }
    Ok(())
}

/// Enregistre une nouvelle version après `base_n` et renvoie son numéro.
pub fn save_version(conn: &Connection, pdf_id: &str, base_n: i64, markdown: &str, label: &str) -> AppResult<i64> {
    check_base(conn, pdf_id, base_n)?;
    let n = base_n + 1;
    conn.execute(
        "INSERT INTO course_versions (pdf_id, n, markdown, label, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![pdf_id, n, markdown, label, now_ms()],
    )?;
    Ok(n)
}

/// Cours actuel `(n, markdown)`. Un ancien cours Claudio reçoit d'abord sa version 1, reconstruite depuis ses pages.
pub fn current(conn: &Connection, pdf_id: &str) -> AppResult<(i64, String)> {
    if let Some(v) = latest(conn, pdf_id)? {
        return Ok(v);
    }
    let pdf = crate::library::get_pdf(conn, pdf_id)?.ok_or_else(|| AppError::other("PDF introuvable."))?;
    let bytes = std::fs::read(crate::library::pdf_path(conn, pdf_id)?).unwrap_or_default();
    if !is_claudio_pdf(&bytes) {
        return Err(AppError::other("Ce PDF n'a pas été créé par Claudio : il ne peut pas être complété."));
    }
    let text = legacy_text(conn, pdf_id, &pdf.title)?.ok_or_else(|| AppError::other("Ouvre le PDF une fois pour qu'il soit lu, puis réessaie."))?;
    let n = save_version(conn, pdf_id, 0, &text, "Cours d'origine (texte récupéré du PDF)")?;
    Ok((n, text))
}

// ---------------------------------------------------------------------------
// Anciens cours (créés avant les versions)
// ---------------------------------------------------------------------------

/// PDF produit par Claudio (pdfmake écrit `creator: "Claudio"` en clair : `(Claudio)`).
pub fn is_claudio_pdf(bytes: &[u8]) -> bool {
    bytes.windows(b"(Claudio)".len()).any(|w| w == b"(Claudio)")
}

/// Texte d'un ancien cours, reconstruit depuis les pages indexées (mise en forme approximative).
pub fn legacy_text(conn: &Connection, pdf_id: &str, title: &str) -> AppResult<Option<String>> {
    let mut st = conn.prepare("SELECT content FROM pdf_chunks WHERE pdf_id = ?1 ORDER BY CAST(page AS INTEGER)")?;
    let pages: Vec<String> = st.query_map(params![pdf_id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let footer = format!("Claudio · {title}");
    let body: Vec<String> = pages
        .iter()
        .flat_map(|p| p.lines())
        .map(str::trim)
        .filter(|l| !l.is_empty() && *l != footer && !l.chars().all(|c| c.is_ascii_digit() || c == '/' || c == ' '))
        .map(str::to_string)
        .collect();
    if body.is_empty() {
        return Ok(None);
    }
    let mut text = body.join("\n\n");
    if !text.starts_with('#') {
        text = format!("# {title}\n\n{text}");
    }
    Ok(Some(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(crate::library::SCHEMA).unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c
    }

    fn op(kind: &str, block: usize, md: &str) -> Op {
        Op { op: kind.into(), block, markdown: md.into() }
    }

    #[test]
    fn split_keeps_fences() {
        let md = "Intro\n\n```python\nx = 1\n\ny = 2\n```\n\n:::piege\nA\n\nB\n:::\n\n$$\na\n\nb\n$$\n\nFin";
        let b = split_blocks(md);
        assert_eq!(b.len(), 5);
        assert!(b[1].starts_with("```python") && b[1].ends_with("```"));
        assert!(b[2].starts_with(":::piege") && b[2].contains("B"));
        assert!(b[3].starts_with("$$") && b[3].contains("b"));
    }

    #[test]
    fn split_heading_alone() {
        assert_eq!(split_blocks("# T\ntexte\nsuite"), vec!["# T".to_string(), "texte\nsuite".to_string()]);
        // « #hashtag » n'est pas un titre.
        assert_eq!(split_blocks("#hashtag\ntexte").len(), 1);
    }

    #[test]
    fn apply_insert_order() {
        let blocks = vec!["# T".to_string(), "A".to_string()];
        let (md, changes) = apply_ops(&blocks, &[op("insert_after", 1, "X"), op("insert_after", 1, "Y")], false).unwrap();
        assert_eq!(md, "# T\n\nX\n\nY\n\nA");
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].context.as_deref(), Some("# T"));
    }

    #[test]
    fn apply_start_and_replace() {
        let blocks = vec!["A [illisible]".to_string(), "B".to_string()];
        let (md, changes) = apply_ops(&blocks, &[op("insert_after", 0, "Z"), op("replace", 1, "A complet")], false).unwrap();
        assert_eq!(md, "Z\n\nA complet\n\nB");
        assert_eq!(changes[1].kind, "replace");
        assert_eq!(changes[1].before.as_deref(), Some("A [illisible]"));
    }

    #[test]
    fn apply_rejects_out_of_range() {
        let blocks = vec!["A".to_string()];
        assert!(apply_ops(&blocks, &[op("insert_after", 99, "X")], false).is_err());
        assert!(apply_ops(&blocks, &[op("replace", 0, "X")], false).is_err());
        assert!(apply_ops(&blocks, &[op("delete", 1, "")], false).is_err());
        assert!(apply_ops(&blocks, &[op("replace", 1, "X"), op("replace", 1, "Y")], false).is_err());
    }

    #[test]
    fn apply_nothing_is_an_error() {
        let blocks = vec!["A".to_string()];
        assert!(apply_ops(&blocks, &[], false).is_err());
        assert!(apply_ops(&blocks, &[op("replace", 1, "A")], false).is_err());
    }

    #[test]
    fn apply_ai_wraps() {
        let blocks = vec!["A".to_string()];
        let (md, _) = apply_ops(&blocks, &[op("insert_after", 1, "Exemple :\n:::piege\nAttention\n:::")], true).unwrap();
        assert_eq!(md, "A\n\n:::ajout\nExemple :\nAttention\n:::");
        assert_eq!(wrap_ai(":::ajout\nX\n:::"), ":::ajout\nX\n:::");
    }

    #[test]
    fn wrapped_block_stays_one_block() {
        let blocks = split_blocks("A\n\n:::ajout\nX\n\nY\n:::\n\nB");
        assert_eq!(blocks.len(), 3);
    }

    #[test]
    fn save_version_conflict() {
        let c = db();
        assert_eq!(save_version(&c, "p", 0, "v1", "Cours créé").unwrap(), 1);
        assert!(save_version(&c, "p", 0, "v1 bis", "x").is_err());
        assert_eq!(save_version(&c, "p", 1, "v2", "Ajout").unwrap(), 2);
        assert_eq!(latest(&c, "p").unwrap(), Some((2, "v2".to_string())));
        assert_eq!(versions(&c, "p").unwrap()[0].n, 2);
        assert_eq!(version(&c, "p", 1).unwrap().as_deref(), Some("v1"));
    }

    #[test]
    fn claudio_pdf_detection() {
        assert!(is_claudio_pdf(b"%PDF-1.3\n12 0 obj\n(Claudio)\nendobj"));
        assert!(!is_claudio_pdf(b"%PDF-1.7 autre document"));
    }

    #[test]
    fn legacy_text_skips_footer() {
        let c = db();
        c.execute("INSERT INTO pdf_chunks (content, pdf_id, page) VALUES (?1, 'p', 1)", params!["Titre\nLigne A\nClaudio · Cours\n1"]).unwrap();
        c.execute("INSERT INTO pdf_chunks (content, pdf_id, page) VALUES (?1, 'p', 2)", params!["Ligne B\n2 / 2"]).unwrap();
        let t = legacy_text(&c, "p", "Cours").unwrap().unwrap();
        assert_eq!(t, "# Cours\n\nTitre\n\nLigne A\n\nLigne B");
        assert_eq!(legacy_text(&c, "vide", "X").unwrap(), None);
    }
}
