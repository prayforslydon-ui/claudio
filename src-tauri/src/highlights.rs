//! Surlignage du PDF : l'IA repère définitions, formules/chiffres et pièges d'examen ; chaque passage
//! est vérifié mot pour mot dans le texte de la page avant d'être enregistré (aucune invention possible).
//! L'étudiant peut aussi surligner lui-même depuis le menu de sélection.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::orchestrator::{collect, new_id, record_usage, st, Call};
use crate::prompts;
use crate::providers::ChatMsg;
use crate::state::AppState;
use crate::study::{extract_json, load_ctx, pick_generator, STUDIO_USAGE_ID};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS pdf_highlights (
    id         TEXT PRIMARY KEY,
    pdf_id     TEXT NOT NULL,
    page       INTEGER NOT NULL,
    quote      TEXT NOT NULL,
    category   TEXT NOT NULL,
    note       TEXT,
    source     TEXT NOT NULL DEFAULT 'ia',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pdf_highlights_pdf ON pdf_highlights(pdf_id, page);
";

pub const CATEGORIES: [&str; 4] = ["definition", "formule", "piege", "cle"];
/// Pages envoyées par appel à l'IA (sortie JSON raisonnable, citations fiables).
const PAGES_PER_CALL: i64 = 12;
/// Pages au plus par demande.
const MAX_PAGES: i64 = 60;
const MAX_PAGE_CHARS: usize = 9_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Highlight {
    pub id: String,
    pub pdf_id: String,
    pub page: i64,
    pub quote: String,
    pub category: String,
    pub note: Option<String>,
    pub source: String,
    pub created_at: i64,
}

/// Forme compacte pour comparer un passage au texte de la page : minuscules, sans espaces ni tirets,
/// ligatures dépliées, apostrophes unifiées. Le même algorithme existe côté interface pour placer
/// le surlignage sur le calque de texte du PDF.
pub fn compact(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            c if c.is_whitespace() => {}
            '-' | '\u{2010}' | '\u{2011}' | '\u{00AD}' => {}
            '\u{2019}' | '\u{2018}' | '\u{02BC}' => out.push('\''),
            '\u{FB00}' => out.push_str("ff"),
            '\u{FB01}' => out.push_str("fi"),
            '\u{FB02}' => out.push_str("fl"),
            '\u{FB03}' => out.push_str("ffi"),
            '\u{FB04}' => out.push_str("ffl"),
            c => out.extend(c.to_lowercase()),
        }
    }
    out
}

fn category(raw: &str) -> &'static str {
    let r = raw.to_lowercase();
    if r.starts_with("def") || r.starts_with("déf") {
        "definition"
    } else if r.starts_with("form") || r.contains("chiffre") || r.contains("seuil") {
        "formule"
    } else if r.starts_with("pi") || r.contains("trap") {
        "piege"
    } else {
        "cle"
    }
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<Highlight> {
    Ok(Highlight {
        id: r.get(0)?,
        pdf_id: r.get(1)?,
        page: r.get(2)?,
        quote: r.get(3)?,
        category: r.get(4)?,
        note: r.get(5)?,
        source: r.get(6)?,
        created_at: r.get(7)?,
    })
}

pub fn list(conn: &Connection, pdf_id: &str) -> AppResult<Vec<Highlight>> {
    let mut stmt = conn.prepare(
        "SELECT id, pdf_id, page, quote, category, note, source, created_at FROM pdf_highlights WHERE pdf_id = ?1 ORDER BY page, created_at",
    )?;
    let rows = stmt.query_map([pdf_id], row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn insert(conn: &Connection, h: &Highlight) -> AppResult<()> {
    conn.execute(
        "INSERT INTO pdf_highlights (id, pdf_id, page, quote, category, note, source, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![h.id, h.pdf_id, h.page, h.quote, h.category, h.note, h.source, h.created_at],
    )?;
    Ok(())
}

/// Texte de chaque page (depuis l'index FTS5).
fn page_texts(conn: &Connection, pdf_id: &str, from: i64, to: i64) -> AppResult<BTreeMap<i64, String>> {
    let mut stmt = conn.prepare("SELECT page, content FROM pdf_chunks WHERE pdf_id = ?1 AND page >= ?2 AND page <= ?3 ORDER BY page, rowid")?;
    let mut map: BTreeMap<i64, String> = BTreeMap::new();
    for r in stmt.query_map(params![pdf_id, from, to], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
        let (page, text) = r?;
        let e = map.entry(page).or_default();
        if !e.is_empty() {
            e.push(' ');
        }
        e.push_str(&text);
    }
    Ok(map)
}

/// Garde les passages présents mot pour mot sur leur page (ou sur une page voisine du lot), sans doublon.
pub fn validate(raw: &serde_json::Value, pages: &BTreeMap<i64, String>, existing: &[String]) -> Vec<(i64, String, &'static str, Option<String>)> {
    let compacts: BTreeMap<i64, String> = pages.iter().map(|(p, t)| (*p, compact(t))).collect();
    let mut seen: Vec<String> = existing.to_vec();
    let mut out = Vec::new();
    for h in raw["highlights"].as_array().into_iter().flatten() {
        let quote = h["quote"].as_str().unwrap_or("").trim().trim_matches(|c| c == '"' || c == '«' || c == '»').trim();
        let c = compact(quote);
        if c.chars().count() < 8 || quote.chars().count() > 320 || seen.contains(&c) {
            continue;
        }
        let claimed = h["page"].as_i64().unwrap_or(0);
        // La page annoncée d'abord, puis les autres pages du lot (l'IA se trompe parfois d'une page).
        let page = std::iter::once(claimed)
            .chain(compacts.keys().copied().filter(|p| *p != claimed))
            .find(|p| compacts.get(p).is_some_and(|t| t.contains(&c)));
        let Some(page) = page else { continue };
        let note = h["note"].as_str().map(str::trim).filter(|n| !n.is_empty()).map(|n| n.chars().take(140).collect());
        seen.push(c);
        out.push((page, quote.to_string(), category(h["category"].as_str().unwrap_or("")), note));
    }
    out
}

// ---------------------------------------------------------------------------
// Commandes
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_highlights(state: State<'_, AppState>, pdf_id: String) -> AppResult<Vec<Highlight>> {
    list(&*state.db()?, &pdf_id)
}

#[tauri::command]
pub fn add_highlight(state: State<'_, AppState>, pdf_id: String, page: i64, quote: String, category: String, note: Option<String>) -> AppResult<Highlight> {
    let quote = quote.trim().to_string();
    if compact(&quote).chars().count() < 2 {
        return Err(AppError::other("Sélection trop courte."));
    }
    let h = Highlight {
        id: new_id("hl"),
        pdf_id,
        page,
        quote: quote.chars().take(2000).collect(),
        category: crate::highlights::category(&category).to_string(),
        note,
        source: "user".into(),
        created_at: now_ms(),
    };
    insert(&*state.db()?, &h)?;
    Ok(h)
}

#[tauri::command]
pub fn delete_highlight(state: State<'_, AppState>, highlight_id: String) -> AppResult<()> {
    state.db()?.execute("DELETE FROM pdf_highlights WHERE id = ?1", [highlight_id])?;
    Ok(())
}

#[tauri::command]
pub fn clear_ai_highlights(state: State<'_, AppState>, pdf_id: String, page_from: Option<i64>, page_to: Option<i64>) -> AppResult<usize> {
    let n = state.db()?.execute(
        "DELETE FROM pdf_highlights WHERE pdf_id = ?1 AND source = 'ia' AND page >= ?2 AND page <= ?3",
        params![pdf_id, page_from.unwrap_or(1), page_to.unwrap_or(i64::MAX)],
    )?;
    Ok(n)
}

#[derive(Serialize, Clone)]
struct Progress<'a> {
    pdf_id: &'a str,
    done: i64,
    total: i64,
}

/// L'IA surligne les pages demandées (par lots de 12 pages). Événement `claudio:hl-progress`.
#[tauri::command]
pub async fn ai_highlight_pdf(app: AppHandle, pdf_id: String, page_from: i64, page_to: i64) -> AppResult<Vec<Highlight>> {
    let state = st(&app);
    let (s, keys) = load_ctx(state)?;
    let from = page_from.max(1);
    let to = page_to.max(from).min(from + MAX_PAGES - 1);
    let (title, all) = {
        let conn = state.db()?;
        let pdf = crate::library::get_pdf(&conn, &pdf_id)?.ok_or_else(|| AppError::other("PDF introuvable."))?;
        if !pdf.indexed {
            return Err(AppError::other("Ce PDF n'est pas encore indexé : patiente quelques secondes après son ouverture."));
        }
        (pdf.title, page_texts(&conn, &pdf_id, from, to)?)
    };
    if all.values().all(|t| t.trim().is_empty()) {
        return Err(AppError::other("Aucun texte sur ces pages (PDF scanné ?) : le surlignage automatique a besoin du texte."));
    }
    let (provider, model) = pick_generator(&s, &keys, to - from + 1, false, false);
    let total = to - from + 1;
    let mut added = Vec::new();
    let mut batch_start = from;
    while batch_start <= to {
        let batch_end = (batch_start + PAGES_PER_CALL - 1).min(to);
        let batch: BTreeMap<i64, String> = all.range(batch_start..=batch_end).map(|(p, t)| (*p, t.clone())).collect();
        if !batch.values().all(|t| t.trim().is_empty()) {
            let mut content = String::new();
            for (p, t) in &batch {
                let text: String = t.chars().take(MAX_PAGE_CHARS).collect();
                content.push_str(&format!("\n<page numero=\"{p}\">\n{text}\n</page>\n"));
            }
            let msgs = vec![ChatMsg::user(format!("{}\n\n<document titre=\"{title}\">{content}</document>", prompts::HIGHLIGHT_PROMPT))];
            let mut call = Call::new(&s, &keys, provider, model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
            call.max_tokens = 8_000;
            let (text, usage) = collect(&state.ctx, &call).await?;
            record_usage(&app, &s, STUDIO_USAGE_ID, None, "surlignage", provider, model, usage);
            let json = extract_json(&text)?;
            let conn = state.db()?;
            let existing: Vec<String> = list(&conn, &pdf_id)?.iter().map(|h| compact(&h.quote)).collect();
            for (page, quote, category, note) in validate(&json, &batch, &existing) {
                let h = Highlight {
                    id: new_id("hl"),
                    pdf_id: pdf_id.clone(),
                    page,
                    quote,
                    category: category.to_string(),
                    note,
                    source: "ia".into(),
                    created_at: now_ms(),
                };
                insert(&conn, &h)?;
                added.push(h);
            }
        }
        let _ = app.emit("claudio:hl-progress", Progress { pdf_id: &pdf_id, done: batch_end - from + 1, total });
        batch_start = batch_end + 1;
    }
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_ignores_spacing_hyphens_ligatures() {
        assert_eq!(compact("Insuf-\nfisance  car­diaque ﬁbrillation l’OAP"), compact("insuffisance cardiaque fibrillation l'OAP"));
    }

    #[test]
    fn validate_keeps_only_verbatim_quotes() {
        let mut pages = BTreeMap::new();
        pages.insert(3, "La clairance de la créatinine est estimée par la formule CKD-EPI.".to_string());
        pages.insert(4, "Piège : la metformine est contre-indiquée si DFG < 30 mL/min.".to_string());
        let raw: serde_json::Value = serde_json::from_str(
            r#"{"highlights":[
              {"page":3,"category":"formule","quote":"estimée par la formule CKD-EPI","note":"à connaître"},
              {"page":3,"category":"piege","quote":"contre-indiquée si DFG < 30 mL/min"},
              {"page":3,"category":"definition","quote":"phrase inventée par le modèle"},
              {"page":3,"category":"formule","quote":"estimée par la  formule CKD-EPI"}
            ]}"#,
        )
        .unwrap();
        let v = validate(&raw, &pages, &[]);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].0, 3);
        assert_eq!(v[0].2, "formule");
        assert_eq!(v[1].0, 4, "page corrigée vers la bonne page du lot");
        assert_eq!(v[1].2, "piege");
    }
}
