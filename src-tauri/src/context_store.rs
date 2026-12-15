//! Stockage hors-contexte (style « Context Mode ») : les gros documents ne vont pas
//! dans l'historique. Ils sont découpés en morceaux, indexés en FTS5, et seuls les
//! extraits pertinents pour la question courante sont injectés dans l'appel API.

use std::collections::HashSet;

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::db::now_ms;
use crate::error::AppResult;

/// Au-delà de cette taille, un fichier/texte part dans le stockage hors-contexte.
pub const OFFCONTEXT_THRESHOLD: usize = 28_000;
const CHUNK_CHARS: usize = 1200;
const OVERLAP_CHARS: usize = 150;
pub const TOP_K: usize = 14;
pub const MAX_INJECT_CHARS: usize = 24_000;

#[derive(Debug, Clone, Serialize)]
pub struct DocInfo {
    pub id: String,
    pub name: String,
    pub chars: usize,
    pub chunks: usize,
}

#[derive(Debug, Clone)]
pub struct Hit {
    pub doc_name: String,
    pub ord: i64,
    pub content: String,
}

pub fn store_document(conn: &Connection, doc_id: &str, chat_id: &str, name: &str, content: &str) -> AppResult<DocInfo> {
    let chunks = chunk(content);
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO context_docs (id, chat_id, name, chars, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![doc_id, chat_id, name, content.chars().count() as i64, now_ms()],
    )?;
    {
        let mut st = tx.prepare("INSERT INTO context_chunks (content, doc_id, chat_id, ord) VALUES (?1, ?2, ?3, ?4)")?;
        for (i, c) in chunks.iter().enumerate() {
            st.execute(params![c, doc_id, chat_id, i as i64])?;
        }
    }
    tx.commit()?;
    Ok(DocInfo { id: doc_id.into(), name: name.into(), chars: content.chars().count(), chunks: chunks.len() })
}

/// Taille totale (en caractères) des documents hors-contexte d'une conversation.
pub fn total_doc_chars(conn: &Connection, chat_id: &str) -> AppResult<usize> {
    let n: i64 = conn.query_row(
        "SELECT COALESCE(SUM(chars), 0) FROM context_docs WHERE chat_id = ?1",
        params![chat_id],
        |r| r.get(0),
    )?;
    Ok(n as usize)
}

pub fn delete_for_chat(conn: &Connection, chat_id: &str) -> AppResult<()> {
    // Une table virtuelle FTS5 ne suit pas les ON DELETE CASCADE : suppression explicite.
    conn.execute("DELETE FROM context_chunks WHERE chat_id = ?1", params![chat_id])?;
    conn.execute("DELETE FROM context_docs WHERE chat_id = ?1", params![chat_id])?;
    Ok(())
}

/// Recherche BM25 des extraits les plus pertinents. Si la question ne contient aucun mot-clé
/// exploitable (« résume ce document »), on retombe sur le début des documents ajoutés à ce tour.
pub fn retrieve(conn: &Connection, chat_id: &str, question: &str, fresh_doc_ids: &[String]) -> AppResult<Vec<Hit>> {
    let mut hits = Vec::new();
    if let Some(q) = fts_query(question) {
        let mut st = conn.prepare(
            "SELECT context_chunks.content, context_chunks.ord, d.name
             FROM context_chunks JOIN context_docs d ON d.id = context_chunks.doc_id
             WHERE context_chunks MATCH ?1 AND context_chunks.chat_id = ?2
             ORDER BY bm25(context_chunks) LIMIT ?3",
        )?;
        let rows = st.query_map(params![q, chat_id, TOP_K as i64], |r| {
            Ok(Hit { content: r.get(0)?, ord: r.get(1)?, doc_name: r.get(2)? })
        })?;
        for r in rows {
            hits.push(r?);
        }
    }
    if hits.is_empty() && !fresh_doc_ids.is_empty() {
        let mut st = conn.prepare(
            "SELECT c.content, c.ord, d.name FROM context_chunks c JOIN context_docs d ON d.id = c.doc_id
             WHERE c.doc_id = ?1 ORDER BY c.ord LIMIT ?2",
        )?;
        let per_doc = (TOP_K / fresh_doc_ids.len()).max(1) as i64;
        for id in fresh_doc_ids {
            let rows = st.query_map(params![id, per_doc], |r| {
                Ok(Hit { content: r.get(0)?, ord: r.get(1)?, doc_name: r.get(2)? })
            })?;
            for r in rows {
                hits.push(r?);
            }
        }
    }
    // Plafond de taille + remise dans l'ordre du document pour la lisibilité.
    let mut total = 0;
    hits.retain(|h| {
        total += h.content.len();
        total <= MAX_INJECT_CHARS
    });
    hits.sort_by(|a, b| a.doc_name.cmp(&b.doc_name).then(a.ord.cmp(&b.ord)));
    Ok(hits)
}

pub fn format_hits(hits: &[Hit]) -> String {
    let mut s = String::from(
        "<extraits_documents>\nExtraits récupérés automatiquement dans les documents joints à cette conversation \
         (recherche plein texte ; le reste des documents n'est pas inclus — dis-le si l'information manque).\n",
    );
    for h in hits {
        s.push_str(&format!("\n### {} — extrait {}\n{}\n", h.doc_name, h.ord + 1, h.content));
    }
    s.push_str("</extraits_documents>");
    s
}

/// Découpe en morceaux d'environ CHUNK_CHARS, alignés sur les lignes, avec un léger recouvrement.
pub fn chunk(text: &str) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut cur = String::new();
    for line in text.lines() {
        // Une ligne géante (JSON minifié…) est elle-même découpée.
        let pieces: Vec<String> = if line.len() > CHUNK_CHARS {
            line.chars().collect::<Vec<_>>().chunks(CHUNK_CHARS).map(|c| c.iter().collect()).collect()
        } else {
            vec![line.to_string()]
        };
        for piece in pieces {
            if cur.len() + piece.len() + 1 > CHUNK_CHARS && !cur.is_empty() {
                let overlap = tail_lines(&cur, OVERLAP_CHARS);
                chunks.push(std::mem::take(&mut cur));
                cur = overlap;
            }
            if !cur.is_empty() {
                cur.push('\n');
            }
            cur.push_str(&piece);
        }
    }
    if !cur.trim().is_empty() {
        chunks.push(cur);
    }
    chunks
}

fn tail_lines(s: &str, max: usize) -> String {
    let mut out: Vec<&str> = Vec::new();
    let mut len = 0;
    for l in s.lines().rev() {
        if len + l.len() > max {
            break;
        }
        len += l.len() + 1;
        out.push(l);
    }
    out.reverse();
    out.join("\n")
}

const STOPWORDS: &[&str] = &[
    // français
    "les", "des", "une", "est", "que", "qui", "dans", "pour", "par", "sur", "avec", "pas", "plus", "mais",
    "son", "ses", "aux", "ces", "cette", "cet", "comment", "quoi", "quel", "quelle", "quels", "quelles",
    "fait", "faire", "peux", "peut", "tu", "moi", "mon", "mes", "ton", "tes", "nous", "vous", "ils", "elle",
    "elles", "leur", "leurs", "donc", "car", "ainsi", "tout", "tous", "toute", "toutes", "être", "avoir",
    "sont", "été", "ici", "là", "dit", "dire", "explique", "expliquer", "résume", "résumer", "donne",
    "document", "fichier", "texte", "selon", "entre", "aussi", "très", "bien",
    // anglais
    "the", "and", "for", "are", "with", "that", "this", "what", "how", "why", "from", "into", "can", "you",
    "your", "does", "did", "was", "were", "have", "has", "had", "not", "but", "about", "which", "when",
    "where", "who", "will", "would", "should", "could", "please", "explain", "file", "text",
];

/// Construit une requête FTS5 sûre : mots-clés entre guillemets (aucune syntaxe FTS injectable),
/// en préfixe (« config* » attrape « configuration »), combinés en OR et classés par BM25.
pub fn fts_query(question: &str) -> Option<String> {
    let stop: HashSet<&str> = STOPWORDS.iter().copied().collect();
    let mut seen = HashSet::new();
    let terms: Vec<String> = question
        .split(|c: char| !(c.is_alphanumeric() || c == '_'))
        .map(|w| w.to_lowercase())
        .filter(|w| w.chars().count() >= 3 && !stop.contains(w.as_str()))
        .filter(|w| seen.insert(w.clone()))
        .take(24)
        .map(|w| format!("\"{}\"*", w.replace('"', "")))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" OR "))
}
