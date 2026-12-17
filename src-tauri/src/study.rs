//! Révision active : flashcards FSRS, QCM / dossiers cliniques, génération par IA
//! (fiches, cartes, questions) et statistiques du tableau de bord.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::db::{self, now_ms, ChatStats};
use crate::error::{AppError, AppResult};
use crate::fsrs::{self, CardState, DAY_MS};
use crate::library::{self, NoteInput};
use crate::orchestrator::{call_provider, collect, new_id, record_usage, st, Call, Keys};
use crate::prompts;
use crate::providers::{ChatMsg, ImageData, Provider};
use crate::settings::{self, Settings};
use crate::state::AppState;

/// Rétention visée par le planificateur (90 % : réglage par défaut d'Anki/FSRS).
const RETENTION: f64 = 0.9;
/// Nouvelles cartes introduites au maximum par jour.
const NEW_PER_DAY: i64 = 30;
/// Identifiant de « conversation » sous lequel la consommation du studio est comptabilisée.
pub(crate) const STUDIO_USAGE_ID: &str = "studio";

pub const EV_GEN: &str = "claudio:gen";
pub const EV_GEN_DONE: &str = "claudio:gen-done";

// ---------------------------------------------------------------------------
// Flashcards
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Card {
    pub id: String,
    pub folder_id: Option<String>,
    pub pdf_id: Option<String>,
    pub note_id: Option<String>,
    pub kind: String,
    pub front: String,
    pub back: String,
    pub page: Option<i64>,
    pub state: i64,
    pub due: i64,
    pub stability: f64,
    pub difficulty: f64,
    pub reps: i64,
    pub lapses: i64,
    pub last_review: Option<i64>,
    pub created_at: i64,
    /// Délai (ms) avant la prochaine échéance pour chacun des 4 boutons.
    pub intervals: [i64; 4],
}

const CARD_COLS: &str = "id, folder_id, pdf_id, note_id, kind, front, back, page, state, due, stability, difficulty,
    reps, lapses, last_review, created_at";

fn card_state(c: &Card) -> CardState {
    CardState {
        state: fsrs::State::from_i64(c.state),
        stability: c.stability,
        difficulty: c.difficulty,
        reps: c.reps,
        lapses: c.lapses,
        last_review: c.last_review,
        due: c.due,
    }
}

fn card_from_row(r: &Row) -> rusqlite::Result<Card> {
    let mut c = Card {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        pdf_id: r.get(2)?,
        note_id: r.get(3)?,
        kind: r.get(4)?,
        front: r.get(5)?,
        back: r.get(6)?,
        page: r.get(7)?,
        state: r.get(8)?,
        due: r.get(9)?,
        stability: r.get(10)?,
        difficulty: r.get(11)?,
        reps: r.get(12)?,
        lapses: r.get(13)?,
        last_review: r.get(14)?,
        created_at: r.get(15)?,
        intervals: [0; 4],
    };
    c.intervals = fsrs::preview(&card_state(&c), now_ms(), RETENTION);
    Ok(c)
}

/// Sous-arbre d'un dossier (le dossier et tous ses descendants), en SQL récursif.
const SUBTREE: &str = "WITH RECURSIVE sub(id) AS (SELECT ?1 UNION ALL SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)";

#[derive(Debug, Default, Deserialize)]
pub struct CardFilter {
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub pdf_id: Option<String>,
    #[serde(default)]
    pub note_id: Option<String>,
}

fn filter_sql(f: &CardFilter) -> (String, String, Vec<String>) {
    // (préfixe CTE, clause WHERE, paramètres)
    if let Some(folder) = &f.folder_id {
        return (SUBTREE.to_string(), "folder_id IN (SELECT id FROM sub)".into(), vec![folder.clone()]);
    }
    if let Some(pdf) = &f.pdf_id {
        return (String::new(), "pdf_id = ?1".into(), vec![pdf.clone()]);
    }
    if let Some(note) = &f.note_id {
        return (String::new(), "note_id = ?1".into(), vec![note.clone()]);
    }
    (String::new(), "1 = 1".into(), vec![])
}

pub fn list_cards(conn: &Connection, f: &CardFilter) -> AppResult<Vec<Card>> {
    let (cte, cond, args) = filter_sql(f);
    let sql = format!("{cte} SELECT {CARD_COLS} FROM flashcards WHERE {cond} ORDER BY created_at DESC");
    let mut st = conn.prepare(&sql)?;
    let rows = st.query_map(rusqlite::params_from_iter(args.iter()), card_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// File du jour : cartes échues (révisions d'abord) puis nouvelles cartes dans la limite quotidienne.
pub fn due_queue(conn: &Connection, f: &CardFilter) -> AppResult<Vec<Card>> {
    let (cte, cond, args) = filter_sql(f);
    let now = now_ms();
    let start_of_day = now - now.rem_euclid(DAY_MS);
    let new_seen_today: i64 = conn.query_row(
        "SELECT COUNT(DISTINCT card_id) FROM review_log WHERE state = 0 AND reviewed_at >= ?1",
        params![start_of_day],
        |r| r.get(0),
    )?;
    let new_quota = (NEW_PER_DAY - new_seen_today).max(0);

    let due_sql = format!(
        "{cte} SELECT {CARD_COLS} FROM flashcards WHERE {cond} AND state != 0 AND due <= {now} ORDER BY due LIMIT 500"
    );
    let new_sql = format!(
        "{cte} SELECT {CARD_COLS} FROM flashcards WHERE {cond} AND state = 0 ORDER BY created_at LIMIT {new_quota}"
    );
    let mut out = Vec::new();
    for sql in [due_sql, new_sql] {
        let mut st = conn.prepare(&sql)?;
        let rows = st.query_map(rusqlite::params_from_iter(args.iter()), card_from_row)?;
        for r in rows {
            out.push(r?);
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewCard {
    pub kind: String,
    pub front: String,
    #[serde(default)]
    pub back: String,
    #[serde(default)]
    pub page: Option<i64>,
}

pub fn insert_card(conn: &Connection, c: &NewCard, folder: Option<&str>, pdf: Option<&str>, note: Option<&str>) -> AppResult<Card> {
    let id = new_id("card");
    let now = now_ms();
    let kind = if c.kind == "cloze" { "cloze" } else { "qa" };
    conn.execute(
        "INSERT INTO flashcards (id, folder_id, pdf_id, note_id, kind, front, back, page, due, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![id, folder, pdf, note, kind, c.front.trim(), c.back.trim(), c.page, now],
    )?;
    get_card(conn, &id)?.ok_or_else(|| AppError::other("carte introuvable"))
}

pub fn get_card(conn: &Connection, id: &str) -> AppResult<Option<Card>> {
    Ok(conn
        .query_row(&format!("SELECT {CARD_COLS} FROM flashcards WHERE id = ?1"), params![id], card_from_row)
        .optional()?)
}

pub fn review_card(conn: &Connection, id: &str, rating: u8) -> AppResult<Card> {
    let card = get_card(conn, id)?.ok_or_else(|| AppError::other("carte introuvable"))?;
    let now = now_ms();
    let next = fsrs::review(&card_state(&card), rating, now, RETENTION);
    conn.execute(
        "UPDATE flashcards SET state = ?2, due = ?3, stability = ?4, difficulty = ?5, reps = ?6, lapses = ?7, last_review = ?8
         WHERE id = ?1",
        params![id, next.state as i64, next.due, next.stability, next.difficulty, next.reps, next.lapses, next.last_review],
    )?;
    conn.execute(
        "INSERT INTO review_log (card_id, rating, state, reviewed_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, rating as i64, card.state, now],
    )?;
    get_card(conn, id)?.ok_or_else(|| AppError::other("carte introuvable"))
}

/// Export CSV importable dans Anki (Fichier → Importer). Les cartes à trous sont converties
/// au format Anki {{c1::…}} et étiquetées « cloze » (à importer avec le type de note « Texte à trous »).
pub fn export_anki_csv(conn: &Connection, f: &CardFilter) -> AppResult<String> {
    let cards = list_cards(conn, f)?;
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\"").replace('\n', "<br>"));
    let mut out = String::from("#separator:Semicolon\n#html:true\n#columns:Recto;Verso;Tags\n");
    for c in cards {
        let (front, tag) = if c.kind == "cloze" {
            let mut n = 0;
            let mut s = String::new();
            let mut rest = c.front.as_str();
            while let Some(start) = rest.find("{{") {
                let Some(end) = rest[start..].find("}}") else { break };
                n += 1;
                s.push_str(&rest[..start]);
                s.push_str(&format!("{{{{c{n}::{}}}}}", &rest[start + 2..start + end]));
                rest = &rest[start + end + 2..];
            }
            s.push_str(rest);
            (s, "claudio cloze")
        } else {
            (c.front.clone(), "claudio")
        };
        let back = match c.page {
            Some(p) if !c.back.is_empty() => format!("{} [p. {p}]", c.back),
            _ => c.back.clone(),
        };
        out.push_str(&format!("{};{};{}\n", quote(&front), quote(&back), quote(tag)));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// QCM / dossiers cliniques
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct Quiz {
    pub id: String,
    pub folder_id: Option<String>,
    pub pdf_id: Option<String>,
    pub kind: String,
    pub title: String,
    pub data: Value,
    pub created_at: i64,
    pub attempts: i64,
    pub avg_score: Option<f64>,
}

fn quiz_from_row(r: &Row) -> rusqlite::Result<Quiz> {
    let data: String = r.get(5)?;
    Ok(Quiz {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        pdf_id: r.get(2)?,
        kind: r.get(3)?,
        title: r.get(4)?,
        data: serde_json::from_str(&data).unwrap_or(Value::Null),
        created_at: r.get(6)?,
        attempts: r.get(7)?,
        avg_score: r.get(8)?,
    })
}

const QUIZ_SQL: &str = "SELECT q.id, q.folder_id, q.pdf_id, q.kind, q.title, q.data_json, q.created_at,
    (SELECT COUNT(*) FROM quiz_history h WHERE h.quiz_id = q.id),
    (SELECT AVG(score) FROM quiz_history h WHERE h.quiz_id = q.id)
    FROM quizzes q";

pub fn list_quizzes(conn: &Connection) -> AppResult<Vec<Quiz>> {
    let mut st = conn.prepare(&format!("{QUIZ_SQL} ORDER BY q.created_at DESC"))?;
    let rows = st.query_map([], quiz_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get_quiz(conn: &Connection, id: &str) -> AppResult<Option<Quiz>> {
    Ok(conn.query_row(&format!("{QUIZ_SQL} WHERE q.id = ?1"), params![id], quiz_from_row).optional()?)
}

#[derive(Debug, Clone, Serialize)]
pub struct MissedQuestion {
    pub quiz_id: String,
    pub quiz_title: String,
    pub question_index: i64,
    pub question: Value,
    pub intro: String,
    pub last_answer: Value,
    pub score: f64,
}

/// « Questions ratées à revoir » : questions dont la DERNIÈRE tentative n'est pas parfaite.
pub fn missed_questions(conn: &Connection) -> AppResult<Vec<MissedQuestion>> {
    let mut st = conn.prepare(
        "SELECT h.quiz_id, q.title, h.question_index, q.data_json, h.answer_json, h.score
         FROM quiz_history h JOIN quizzes q ON q.id = h.quiz_id
         WHERE h.id IN (SELECT MAX(id) FROM quiz_history GROUP BY quiz_id, question_index) AND h.correct = 0
         ORDER BY h.created_at DESC LIMIT 200",
    )?;
    let rows = st.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, f64>(5)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (quiz_id, quiz_title, idx, data, answer, score) = row?;
        let data: Value = serde_json::from_str(&data).unwrap_or(Value::Null);
        let question = data["questions"][idx as usize].clone();
        if question.is_null() {
            continue;
        }
        out.push(MissedQuestion {
            quiz_id,
            quiz_title,
            question_index: idx,
            question,
            intro: data["intro"].as_str().unwrap_or_default().to_string(),
            last_answer: serde_json::from_str(&answer).unwrap_or(Value::Null),
            score,
        });
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Génération par IA
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
pub struct GenSource {
    #[serde(default)]
    pub pdf_id: Option<String>,
    #[serde(default)]
    pub note_id: Option<String>,
    /// Texte libre (sélection dans le PDF).
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub page_from: Option<i64>,
    #[serde(default)]
    pub page_to: Option<i64>,
    #[serde(default)]
    pub heavy: bool,
}

pub(crate) struct Gathered {
    pub content: String,
    pub pages: i64,
    pub title: String,
    pub folder_id: Option<String>,
    pub whole_pdf: bool,
}

pub(crate) fn gather(conn: &Connection, src: &GenSource, max_chars: usize) -> AppResult<Gathered> {
    if let Some(text) = src.text.as_deref().filter(|t| !t.trim().is_empty()) {
        let folder_id = match &src.pdf_id {
            Some(id) => library::get_pdf(conn, id)?.and_then(|p| p.folder_id),
            None => None,
        };
        let page = src.page_from.map(|p| format!(" [p. {p}]")).unwrap_or_default();
        return Ok(Gathered { content: format!("{text}{page}"), pages: 1, title: "Sélection".into(), folder_id, whole_pdf: false });
    }
    if let Some(id) = &src.pdf_id {
        let pdf = library::get_pdf(conn, id)?.ok_or_else(|| AppError::other("PDF introuvable."))?;
        if !pdf.indexed {
            return Err(AppError::other("Ce PDF n'est pas encore indexé : ouvre-le une fois dans l'Atelier pour extraire son texte."));
        }
        let (content, pages) = library::pages_text(conn, id, src.page_from, src.page_to, max_chars)?;
        if content.trim().is_empty() {
            return Err(AppError::other("Aucun texte extractible sur ces pages (PDF scanné ?). Utilise la capture de zone pour envoyer les images."));
        }
        let whole_pdf = src.page_from.is_none() && src.page_to.is_none();
        return Ok(Gathered { content, pages, title: pdf.title, folder_id: pdf.folder_id, whole_pdf });
    }
    if let Some(id) = &src.note_id {
        let note = library::get_note(conn, id)?.ok_or_else(|| AppError::other("Fiche introuvable."))?;
        let content: String = note.content.chars().take(max_chars).collect();
        return Ok(Gathered { content, pages: 0, title: note.title, folder_id: note.folder_id, whole_pdf: false });
    }
    Err(AppError::other("Aucune source fournie (PDF, fiche ou sélection)."))
}

/// Routage médical : gros polycopié entier (> 50 pages) → Gemini (grande fenêtre de contexte) ;
/// sinon Claude (Opus en Mode Raisonnement Lourd). Bascule sur l'autre si une connexion manque.
pub(crate) fn pick_generator<'a>(s: &'a Settings, keys: &Keys, pages: i64, whole_pdf: bool, heavy: bool) -> (Provider, &'a str) {
    let claude = (Provider::Claude, if heavy { s.heavy_model.as_str() } else { s.claude_model.as_str() });
    let gemini = (Provider::Gemini, s.gemini_model_for_backend());
    let order = if whole_pdf && pages > 50 { [gemini, claude] } else { [claude, gemini] };
    order.into_iter().find(|(p, _)| keys.get(*p).is_ok()).unwrap_or(order[0])
}

pub(crate) fn max_chars_for(p: Provider) -> usize {
    match p {
        Provider::Gemini => 600_000,
        Provider::Claude => 180_000,
    }
}

/// Extrait le premier objet JSON d'une réponse (tolère les blocs ```json et le texte autour).
pub fn extract_json(text: &str) -> AppResult<Value> {
    let start = text.find('{').ok_or_else(|| AppError::other("La réponse de l'IA ne contient pas de JSON."))?;
    let end = text.rfind('}').ok_or_else(|| AppError::other("JSON incomplet dans la réponse de l'IA."))?;
    serde_json::from_str(&text[start..=end]).map_err(|e| AppError::other(format!("JSON invalide renvoyé par l'IA : {e}")))
}

pub(crate) fn load_ctx(state: &AppState) -> AppResult<(Settings, Keys)> {
    let s = settings::load(&*state.db()?)?;
    let keys = Keys::load(&s);
    Ok((s, keys))
}

pub(crate) async fn generate_json(app: &AppHandle, src: &GenSource, instructions: String) -> AppResult<(Value, Gathered)> {
    let state = st(app);
    let (s, keys) = load_ctx(state)?;
    // Taille max dépend du fournisseur choisi, lui-même dépendant du nombre de pages : on choisit large d'abord.
    let gathered = {
        let conn = state.db()?;
        gather(&conn, src, max_chars_for(Provider::Gemini))?
    };
    let (provider, model) = pick_generator(&s, &keys, gathered.pages, gathered.whole_pdf, src.heavy);
    let content: String = gathered.content.chars().take(max_chars_for(provider)).collect();
    let msgs = vec![ChatMsg::user(format!("{instructions}\n\n<contenu source=\"{}\">\n{content}\n</contenu>", gathered.title))];
    let mut call = Call::new(&s, &keys, provider, model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
    call.max_tokens = s.max_tokens.max(16_000);
    let (text, usage) = collect(&state.ctx, &call).await?;
    record_usage(app, &s, STUDIO_USAGE_ID, None, "generation", provider, model, usage);
    Ok((extract_json(&text)?, gathered))
}

// ---------------------------------------------------------------------------
// Tableau de bord
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct SubjectStat {
    pub folder_id: String,
    pub name: String,
    pub cards: i64,
    pub due: i64,
    pub mastered: i64,
    pub quiz_answers: i64,
    pub quiz_avg: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Dashboard {
    pub cards_total: i64,
    pub cards_due: i64,
    pub cards_new: i64,
    pub cards_mastered: i64,
    pub reviews_today: i64,
    pub reviews_by_day: Vec<(i64, i64)>,
    pub retention_30d: Option<f64>,
    pub streak_days: i64,
    pub quiz_answers: i64,
    pub quiz_avg: Option<f64>,
    pub missed: i64,
    pub pdfs: i64,
    pub notes: i64,
    pub subjects: Vec<SubjectStat>,
    pub usage: ChatStats,
}

fn scalar(conn: &Connection, sql: &str, args: impl rusqlite::Params) -> AppResult<i64> {
    Ok(conn.query_row(sql, args, |r| r.get::<_, Option<i64>>(0))?.unwrap_or(0))
}

pub fn dashboard(conn: &Connection) -> AppResult<Dashboard> {
    let now = now_ms();
    let today = now - now.rem_euclid(DAY_MS);
    let cards_total = scalar(conn, "SELECT COUNT(*) FROM flashcards", [])?;
    let cards_due = scalar(conn, "SELECT COUNT(*) FROM flashcards WHERE state != 0 AND due <= ?1", params![now])?;
    let cards_new = scalar(conn, "SELECT COUNT(*) FROM flashcards WHERE state = 0", [])?;
    let cards_mastered = scalar(conn, "SELECT COUNT(*) FROM flashcards WHERE stability >= 21", [])?;
    let reviews_today = scalar(conn, "SELECT COUNT(*) FROM review_log WHERE reviewed_at >= ?1", params![today])?;

    let mut reviews_by_day = Vec::new();
    {
        let mut st = conn.prepare(
            "SELECT (reviewed_at - (reviewed_at % 86400000)) AS d, COUNT(*) FROM review_log
             WHERE reviewed_at >= ?1 GROUP BY d ORDER BY d",
        )?;
        let rows = st.query_map(params![today - 364 * DAY_MS], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
        for r in rows {
            reviews_by_day.push(r?);
        }
    }
    let streak_days = {
        let days: std::collections::HashSet<i64> = reviews_by_day.iter().map(|(d, _)| *d).collect();
        let mut n = 0;
        let mut d = today;
        if !days.contains(&d) {
            d -= DAY_MS; // la série n'est pas rompue tant qu'on n'a pas encore révisé aujourd'hui
        }
        while days.contains(&d) {
            n += 1;
            d -= DAY_MS;
        }
        n
    };
    let retention_30d: Option<f64> = conn.query_row(
        "SELECT AVG(CASE WHEN rating > 1 THEN 1.0 ELSE 0.0 END) FROM review_log WHERE state = 2 AND reviewed_at >= ?1",
        params![now - 30 * DAY_MS],
        |r| r.get(0),
    )?;
    let quiz_answers = scalar(conn, "SELECT COUNT(*) FROM quiz_history", [])?;
    let quiz_avg: Option<f64> = conn.query_row("SELECT AVG(score) FROM quiz_history", [], |r| r.get(0))?;
    let missed = scalar(
        conn,
        "SELECT COUNT(*) FROM quiz_history WHERE id IN (SELECT MAX(id) FROM quiz_history GROUP BY quiz_id, question_index) AND correct = 0",
        [],
    )?;
    let pdfs = scalar(conn, "SELECT COUNT(*) FROM pdfs", [])?;
    let notes = scalar(conn, "SELECT COUNT(*) FROM notes", [])?;

    let mut subjects = Vec::new();
    for f in library::list_folders(conn)?.into_iter().filter(|f| f.parent_id.is_none()) {
        let cards = scalar(conn, &format!("{SUBTREE} SELECT COUNT(*) FROM flashcards WHERE folder_id IN (SELECT id FROM sub)"), params![f.id])?;
        let due = scalar(
            conn,
            &format!("{SUBTREE} SELECT COUNT(*) FROM flashcards WHERE folder_id IN (SELECT id FROM sub) AND state != 0 AND due <= ?2"),
            params![f.id, now],
        )?;
        let mastered = scalar(
            conn,
            &format!("{SUBTREE} SELECT COUNT(*) FROM flashcards WHERE folder_id IN (SELECT id FROM sub) AND stability >= 21"),
            params![f.id],
        )?;
        let (quiz_answers, quiz_avg): (i64, Option<f64>) = conn.query_row(
            &format!(
                "{SUBTREE} SELECT COUNT(*), AVG(h.score) FROM quiz_history h JOIN quizzes q ON q.id = h.quiz_id
                 WHERE q.folder_id IN (SELECT id FROM sub)"
            ),
            params![f.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        subjects.push(SubjectStat { folder_id: f.id, name: f.name, cards, due, mastered, quiz_answers, quiz_avg });
    }

    Ok(Dashboard {
        cards_total,
        cards_due,
        cards_new,
        cards_mastered,
        reviews_today,
        reviews_by_day,
        retention_30d,
        streak_days,
        quiz_answers,
        quiz_avg,
        missed,
        pdfs,
        notes,
        subjects,
        usage: db::global_stats(conn)?,
    })
}

// ---------------------------------------------------------------------------
// Commandes Tauri
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_cards_cmd(state: State<'_, AppState>, filter: Option<CardFilter>) -> AppResult<Vec<Card>> {
    list_cards(&*state.db()?, &filter.unwrap_or_default())
}

#[tauri::command]
pub fn due_cards(state: State<'_, AppState>, filter: Option<CardFilter>) -> AppResult<Vec<Card>> {
    due_queue(&*state.db()?, &filter.unwrap_or_default())
}

#[tauri::command]
pub fn review_card_cmd(state: State<'_, AppState>, card_id: String, rating: u8) -> AppResult<Card> {
    review_card(&*state.db()?, &card_id, rating)
}

#[tauri::command]
pub fn add_card(
    state: State<'_, AppState>,
    card: NewCard,
    folder_id: Option<String>,
    pdf_id: Option<String>,
    note_id: Option<String>,
) -> AppResult<Card> {
    insert_card(&*state.db()?, &card, folder_id.as_deref(), pdf_id.as_deref(), note_id.as_deref())
}

#[tauri::command]
pub fn update_card(state: State<'_, AppState>, card_id: String, front: String, back: String) -> AppResult<Card> {
    let conn = state.db()?;
    conn.execute("UPDATE flashcards SET front = ?2, back = ?3 WHERE id = ?1", params![card_id, front, back])?;
    get_card(&conn, &card_id)?.ok_or_else(|| AppError::other("carte introuvable"))
}

#[tauri::command]
pub fn delete_card(state: State<'_, AppState>, card_id: String) -> AppResult<()> {
    state.db()?.execute("DELETE FROM flashcards WHERE id = ?1", params![card_id])?;
    Ok(())
}

#[tauri::command]
pub fn export_anki(state: State<'_, AppState>, filter: Option<CardFilter>, path: String) -> AppResult<usize> {
    let csv = export_anki_csv(&*state.db()?, &filter.unwrap_or_default())?;
    let lines = csv.lines().count().saturating_sub(3);
    std::fs::write(&path, csv).map_err(|e| AppError::other(format!("écriture du CSV : {e}")))?;
    Ok(lines)
}

#[tauri::command]
pub fn list_quizzes_cmd(state: State<'_, AppState>) -> AppResult<Vec<Quiz>> {
    list_quizzes(&*state.db()?)
}

#[tauri::command]
pub fn delete_quiz(state: State<'_, AppState>, quiz_id: String) -> AppResult<()> {
    state.db()?.execute("DELETE FROM quizzes WHERE id = ?1", params![quiz_id])?;
    Ok(())
}

#[tauri::command]
pub fn record_quiz_answer(
    state: State<'_, AppState>,
    quiz_id: String,
    question_index: i64,
    answer: Vec<String>,
    score: f64,
) -> AppResult<()> {
    state.db()?.execute(
        "INSERT INTO quiz_history (quiz_id, question_index, answer_json, score, correct, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![quiz_id, question_index, serde_json::to_string(&answer)?, score, score >= 0.999, now_ms()],
    )?;
    Ok(())
}

#[tauri::command]
pub fn missed_questions_cmd(state: State<'_, AppState>) -> AppResult<Vec<MissedQuestion>> {
    missed_questions(&*state.db()?)
}

#[tauri::command]
pub fn get_dashboard(state: State<'_, AppState>) -> AppResult<Dashboard> {
    dashboard(&*state.db()?)
}

/// Génère des flashcards depuis un PDF (ou une plage de pages), une fiche ou une sélection.
#[tauri::command]
pub async fn generate_flashcards(app: AppHandle, source: GenSource, count: Option<u32>) -> AppResult<Vec<Card>> {
    let count = count.unwrap_or(20).clamp(1, 80);
    let (json, gathered) = generate_json(&app, &source, prompts::flashcards_prompt(count)).await?;
    let items = json["cards"].as_array().cloned().unwrap_or_default();
    if items.is_empty() {
        return Err(AppError::other("L'IA n'a renvoyé aucune carte."));
    }
    let conn = st(&app).db()?;
    let mut out = Vec::new();
    for it in items {
        let card: NewCard = match serde_json::from_value(it) {
            Ok(c) => c,
            Err(_) => continue,
        };
        if card.front.trim().is_empty() {
            continue;
        }
        out.push(insert_card(
            &conn,
            &card,
            gathered.folder_id.as_deref(),
            source.pdf_id.as_deref(),
            source.note_id.as_deref(),
        )?);
    }
    Ok(out)
}

/// Une flashcard à partir du passage surligné dans le PDF.
#[tauri::command]
pub async fn card_from_selection(app: AppHandle, text: String, page: Option<i64>, pdf_id: Option<String>) -> AppResult<Card> {
    let source = GenSource { text: Some(text), page_from: page, pdf_id: pdf_id.clone(), ..Default::default() };
    let (json, gathered) = generate_json(&app, &source, prompts::CARD_FROM_SELECTION.to_string()).await?;
    let mut card: NewCard = serde_json::from_value(json).map_err(|e| AppError::other(format!("carte invalide : {e}")))?;
    card.page = card.page.or(page);
    insert_card(&*st(&app).db()?, &card, gathered.folder_id.as_deref(), pdf_id.as_deref(), None)
}

/// Génère une série de QRM ou un dossier clinique progressif, basé strictement sur la source.
#[tauri::command]
pub async fn generate_quiz(app: AppHandle, source: GenSource, kind: String, count: Option<u32>) -> AppResult<Quiz> {
    let kind = if kind == "cas" { "cas" } else { "qcm" };
    let count = count.unwrap_or(if kind == "cas" { 6 } else { 10 }).clamp(1, 40);
    let (json, gathered) = generate_json(&app, &source, prompts::quiz_prompt(kind, count)).await?;
    let questions = json["questions"].as_array().map(|q| q.len()).unwrap_or(0);
    if questions == 0 {
        return Err(AppError::other("L'IA n'a renvoyé aucune question."));
    }
    let id = new_id("quiz");
    let title = json["title"]
        .as_str()
        .filter(|t| !t.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{} — {}", if kind == "cas" { "Dossier" } else { "QRM" }, gathered.title));
    let conn = st(&app).db()?;
    conn.execute(
        "INSERT INTO quizzes (id, folder_id, pdf_id, kind, title, data_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, gathered.folder_id, source.pdf_id, kind, title, json.to_string(), now_ms()],
    )?;
    get_quiz(&conn, &id)?.ok_or_else(|| AppError::other("quiz introuvable"))
}

#[derive(Serialize, Clone)]
pub(crate) struct GenDelta<'a> {
    pub job_id: &'a str,
    pub delta: &'a str,
}

#[derive(Serialize, Clone)]
pub(crate) struct GenDone<'a> {
    pub job_id: &'a str,
    pub error: Option<String>,
    pub model: &'a str,
}

/// Génère une fiche de cours en streaming (événements `claudio:gen`) et l'enregistre à la fin.
/// Retourne immédiatement : la fiche apparaît vide puis se remplit en direct dans l'éditeur.
#[tauri::command]
pub async fn generate_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    source: GenSource,
    format: String,
    title: String,
) -> AppResult<()> {
    let (s, keys) = load_ctx(&state)?;
    let gathered = {
        let conn = state.db()?;
        let g = gather(&conn, &source, max_chars_for(Provider::Gemini))?;
        library::upsert_note(
            &conn,
            &NoteInput {
                id: note_id.clone(),
                folder_id: g.folder_id.clone(),
                pdf_id: source.pdf_id.clone(),
                title: title.clone(),
                format: Some(format.clone()),
                content: String::new(),
            },
        )?;
        g
    };
    let cancel = state.register(&note_id);
    tauri::async_runtime::spawn(async move {
        let state = st(&app);
        let (provider, model) = pick_generator(&s, &keys, gathered.pages, gathered.whole_pdf, source.heavy);
        let content: String = gathered.content.chars().take(max_chars_for(provider)).collect();
        let msgs = vec![ChatMsg::user(format!(
            "{}\n\n<extraits source=\"{}\">\n{content}\n</extraits>",
            prompts::note_prompt(&format, &title),
            gathered.title
        ))];
        let mut call = Call::new(&s, &keys, provider, model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
        call.max_tokens = s.max_tokens.max(16_000);
        let mut out = String::new();
        let job_id = note_id.as_str();
        let result = call_provider(&state.ctx, &call, cancel.as_ref(), &mut out, |d| {
            let _ = app.emit(EV_GEN, GenDelta { job_id, delta: d });
        })
        .await;
        let error = match result {
            Ok(usage) => {
                record_usage(&app, &s, STUDIO_USAGE_ID, None, "fiche", provider, model, usage);
                None
            }
            Err(e) => Some(e.to_string()),
        };
        if let Ok(conn) = state.db() {
            let _ = library::upsert_note(
                &conn,
                &NoteInput {
                    id: note_id.clone(),
                    folder_id: gathered.folder_id.clone(),
                    pdf_id: source.pdf_id.clone(),
                    title: title.clone(),
                    format: Some(format.clone()),
                    content: out.clone(),
                },
            );
        }
        state.unregister(&note_id);
        let _ = app.emit(EV_GEN_DONE, GenDone { job_id: &note_id, error, model });
    });
    Ok(())
}

/// Photos de cours manuscrit → `{chapter, title, markdown}` : le front range dans le chapitre et crée le PDF.
#[tauri::command]
pub async fn photos_to_course(app: AppHandle, state: State<'_, AppState>, images: Vec<ImageData>, chapters: Vec<String>) -> AppResult<Value> {
    if images.is_empty() {
        return Err(AppError::other("Ajoute au moins une photo."));
    }
    let (s, keys) = load_ctx(&state)?;
    // Claude d'abord : il lit les photos en mode abonnement ; Gemini en secours (comme la correction des exercices).
    let order = [(Provider::Claude, s.claude_model.clone()), (Provider::Gemini, s.gemini_model_for_backend().to_string())];
    let (provider, model) = order
        .iter()
        .find(|(p, _)| keys.get(*p).is_ok())
        .cloned()
        .ok_or_else(|| AppError::other("Connecte au moins une IA (abonnement ou clé API) pour lire les photos."))?;
    let msgs = vec![ChatMsg::user(prompts::photo_course_prompt(&chapters)).with_images(images)];
    let mut call = Call::new(&s, &keys, provider, &model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
    call.max_tokens = s.max_tokens.max(16_000);
    let (text, usage) = collect(&state.ctx, &call).await?;
    record_usage(&app, &s, STUDIO_USAGE_ID, None, "photos-cours", provider, &model, usage);
    let json = extract_json(&text)?;
    if json["markdown"].as_str().map(|m| m.trim().is_empty()).unwrap_or(true) {
        return Err(AppError::other("L'IA n'a pas réussi à lire ces photos."));
    }
    Ok(json)
}

/// « Ajouter au cours » : l'IA range un nouveau contenu (texte de l'élève, photos, ou réponse de l'IA) dans le cours.
/// Rien n'est enregistré ici : on renvoie l'aperçu `{base_n, markdown, changes, label}`, que l'élève valide ou non.
#[tauri::command]
pub async fn course_propose(app: AppHandle, state: State<'_, AppState>, pdf_id: String, text: String, images: Vec<ImageData>, source: String) -> AppResult<Value> {
    if text.trim().is_empty() && images.is_empty() {
        return Err(AppError::other("Rien à ajouter : écris un texte ou joins une photo."));
    }
    let from_student = source != "ia";
    let (base_n, current) = crate::course::current(&*state.db()?, &pdf_id)?;
    let blocks = crate::course::split_blocks(&current);
    let (s, keys) = load_ctx(&state)?;
    let order = [(Provider::Claude, s.claude_model.clone()), (Provider::Gemini, s.gemini_model_for_backend().to_string())];
    let (provider, model) = order
        .iter()
        .find(|(p, _)| keys.get(*p).is_ok())
        .cloned()
        .ok_or_else(|| AppError::other("Connecte au moins une IA (abonnement ou clé API) pour compléter le cours."))?;
    let prompt = prompts::course_integrate_prompt(from_student, &crate::course::numbered(&blocks), &text);
    let msgs = vec![ChatMsg::user(prompt).with_images(images)];
    let mut call = Call::new(&s, &keys, provider, &model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
    call.max_tokens = s.max_tokens.max(16_000);
    let (out, usage) = collect(&state.ctx, &call).await?;
    record_usage(&app, &s, STUDIO_USAGE_ID, None, "cours-ajout", provider, &model, usage);
    let json = extract_json(&out)?;
    let ops: Vec<crate::course::Op> =
        serde_json::from_value(json["ops"].clone()).map_err(|_| AppError::other("L'IA n'a pas répondu dans le bon format. Réessaie."))?;
    let (markdown, changes) = crate::course::apply_ops(&blocks, &ops, !from_student)?;
    let fallback = if from_student { "Ajout de tes documents" } else { "Ajout depuis la discussion" };
    let label: String = json["label"].as_str().map(str::trim).filter(|l| !l.is_empty()).unwrap_or(fallback).chars().take(80).collect();
    Ok(serde_json::json!({ "base_n": base_n, "markdown": markdown, "changes": changes, "label": label }))
}

/// Transcription d'un cours oral → `{chapter, title, markdown}`, rédigé par parties (pas de JSON tronqué).
/// Le texte (éventuellement corrigé par l'utilisateur) est enregistré d'abord : « Réessayer » repart de lui.
#[tauri::command]
pub async fn lecture_to_course(app: AppHandle, state: State<'_, AppState>, id: String, transcript: String, chapters: Vec<String>) -> AppResult<Value> {
    crate::transcribe::set_transcript(&*state.db()?, &id, &transcript)?;
    let parts = crate::transcribe::split_words(&transcript, 6000);
    if parts.is_empty() {
        return Err(AppError::other("La transcription est vide."));
    }
    let (s, keys) = load_ctx(&state)?;
    let order = [(Provider::Claude, s.claude_model.clone()), (Provider::Gemini, s.gemini_model_for_backend().to_string())];
    let (provider, model) = order
        .iter()
        .find(|(p, _)| keys.get(*p).is_ok())
        .cloned()
        .ok_or_else(|| AppError::other("Connecte au moins une IA (abonnement ou clé API) pour créer le cours."))?;
    let total = parts.len();
    let progress = |part: usize| {
        let _ = app.emit("claudio:course-progress", serde_json::json!({ "id": id, "part": part, "total": total }));
    };

    // 1. Chapitre et titre, d'après le début du cours.
    progress(0);
    let start = crate::transcribe::split_words(&parts[0], 3000).remove(0);
    let msgs = vec![ChatMsg::user(format!("{}\n\n<transcription>{start}</transcription>", prompts::lecture_outline_prompt(&chapters)))];
    let call = Call::new(&s, &keys, provider, &model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
    let (text, usage) = collect(&state.ctx, &call).await?;
    record_usage(&app, &s, STUDIO_USAGE_ID, None, "cours-oral", provider, &model, usage);
    let outline = extract_json(&text)?;
    let chapter = outline["chapter"].as_str().unwrap_or("").trim().to_string();
    let title = outline["title"].as_str().map(str::trim).filter(|t| !t.is_empty()).unwrap_or(&chapter).to_string();

    // 2. Chaque partie réécrite au propre, dans l'ordre.
    let mut markdown = Vec::with_capacity(total);
    for (i, part) in parts.iter().enumerate() {
        progress(i + 1);
        let msgs = vec![ChatMsg::user(format!("{}\n\n<transcription>{part}</transcription>", prompts::lecture_part_prompt(i + 1, total, &title)))];
        let mut call = Call::new(&s, &keys, provider, &model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
        call.max_tokens = s.max_tokens.max(16_000);
        let (md, usage) = collect(&state.ctx, &call).await?;
        record_usage(&app, &s, STUDIO_USAGE_ID, None, "cours-oral", provider, &model, usage);
        if md.trim().is_empty() {
            return Err(AppError::other(format!("L'IA n'a rien renvoyé pour la partie {}/{total}.", i + 1)));
        }
        markdown.push(md.trim().to_string());
    }
    Ok(serde_json::json!({ "chapter": chapter, "title": title, "markdown": markdown.join("\n\n") }))
}
