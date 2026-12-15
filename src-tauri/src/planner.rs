//! Planning de révision : examens à venir, séances générées par l'IA à partir de la progression réelle
//! (cartes dues, scores de QCM et d'exercices), journal Pomodoro et rappels par notification.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::orchestrator::{collect, new_id, record_usage, st, Call};
use crate::prompts;
use crate::providers::ChatMsg;
use crate::settings;
use crate::state::AppState;
use crate::study::{self, extract_json, load_ctx, pick_generator, STUDIO_USAGE_ID};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS exams (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    folder_id   TEXT,
    date        TEXT NOT NULL,          -- AAAA-MM-JJ
    importance  INTEGER NOT NULL DEFAULT 2,
    notes       TEXT,
    created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_sessions (
    id          TEXT PRIMARY KEY,
    exam_id     TEXT,
    folder_id   TEXT,
    date        TEXT NOT NULL,          -- AAAA-MM-JJ
    start       TEXT,                   -- HH:MM (facultatif)
    minutes     INTEGER NOT NULL,
    title       TEXT NOT NULL,
    kind        TEXT NOT NULL,
    details     TEXT,
    done        INTEGER NOT NULL DEFAULT 0,
    source      TEXT NOT NULL DEFAULT 'ia',
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_sessions_date ON plan_sessions(date);
CREATE TABLE IF NOT EXISTS pomodoros (
    id          TEXT PRIMARY KEY,
    day         TEXT NOT NULL,          -- AAAA-MM-JJ (heure locale de l'appareil)
    minutes     INTEGER NOT NULL,
    label       TEXT,
    folder_id   TEXT,
    session_id  TEXT,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pomodoros_day ON pomodoros(day);
";

const KINDS: [&str; 7] = ["cours", "fiche", "flashcards", "qcm", "exercices", "annales", "revision"];
const MAX_HORIZON_DAYS: i64 = 120;

// ---------------------------------------------------------------------------
// Dates (AAAA-MM-JJ) sans dépendance : jours depuis 1970 (algorithme de H. Hinnant)
// ---------------------------------------------------------------------------

pub fn parse_date(s: &str) -> Option<i64> {
    let mut it = s.trim().splitn(3, '-');
    let y: i64 = it.next()?.parse().ok()?;
    let m: i64 = it.next()?.parse().ok()?;
    let d: i64 = it.next()?.get(..2)?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || !(1970..=2200).contains(&y) {
        return None;
    }
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    // Rejette les dates impossibles (31 février…).
    (format_date(days) == format!("{y:04}-{m:02}-{d:02}")).then_some(days)
}

pub fn format_date(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

/// 0 = lundi … 6 = dimanche.
pub fn weekday(days: i64) -> i64 {
    (days + 3).rem_euclid(7)
}

const WEEKDAYS: [&str; 7] = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

fn valid_time(t: &str) -> bool {
    let b = t.as_bytes();
    b.len() == 5 && b[2] == b':' && t[..2].parse::<u8>().is_ok_and(|h| h < 24) && t[3..].parse::<u8>().is_ok_and(|m| m < 60)
}

// ---------------------------------------------------------------------------
// Modèles
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Exam {
    #[serde(default)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub date: String,
    #[serde(default = "two")]
    pub importance: i64,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub created_at: i64,
}

fn two() -> i64 {
    2
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanSession {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub exam_id: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub date: String,
    #[serde(default)]
    pub start: Option<String>,
    pub minutes: i64,
    pub title: String,
    pub kind: String,
    #[serde(default)]
    pub details: Option<String>,
    #[serde(default)]
    pub done: bool,
    #[serde(default = "user_source")]
    pub source: String,
    #[serde(default)]
    pub created_at: i64,
}

fn user_source() -> String {
    "user".into()
}

fn exam_row(r: &Row) -> rusqlite::Result<Exam> {
    Ok(Exam {
        id: r.get(0)?,
        title: r.get(1)?,
        folder_id: r.get(2)?,
        date: r.get(3)?,
        importance: r.get(4)?,
        notes: r.get(5)?,
        created_at: r.get(6)?,
    })
}

fn session_row(r: &Row) -> rusqlite::Result<PlanSession> {
    Ok(PlanSession {
        id: r.get(0)?,
        exam_id: r.get(1)?,
        folder_id: r.get(2)?,
        date: r.get(3)?,
        start: r.get(4)?,
        minutes: r.get(5)?,
        title: r.get(6)?,
        kind: r.get(7)?,
        details: r.get(8)?,
        done: r.get::<_, i64>(9)? != 0,
        source: r.get(10)?,
        created_at: r.get(11)?,
    })
}

const SESSION_COLS: &str = "id, exam_id, folder_id, date, start, minutes, title, kind, details, done, source, created_at";

pub fn list_exams(conn: &Connection) -> AppResult<Vec<Exam>> {
    let mut s = conn.prepare("SELECT id, title, folder_id, date, importance, notes, created_at FROM exams ORDER BY date, title")?;
    let rows = s.query_map([], exam_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn sessions_between(conn: &Connection, from: &str, to: &str) -> AppResult<Vec<PlanSession>> {
    let mut s = conn.prepare(&format!(
        "SELECT {SESSION_COLS} FROM plan_sessions WHERE date >= ?1 AND date <= ?2 ORDER BY date, COALESCE(start, '99:99'), created_at"
    ))?;
    let rows = s.query_map(params![from, to], session_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn insert_session(conn: &Connection, x: &PlanSession) -> AppResult<()> {
    conn.execute(
        &format!("INSERT INTO plan_sessions ({SESSION_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"),
        params![
            x.id,
            x.exam_id,
            x.folder_id,
            x.date,
            x.start,
            x.minutes,
            x.title,
            x.kind,
            x.details,
            x.done as i64,
            x.source,
            x.created_at
        ],
    )?;
    Ok(())
}

fn clean_session(mut x: PlanSession) -> AppResult<PlanSession> {
    if parse_date(&x.date).is_none() {
        return Err(AppError::other("Date invalide (format AAAA-MM-JJ)."));
    }
    x.start = x.start.filter(|t| valid_time(t));
    x.minutes = x.minutes.clamp(5, 480);
    x.title = x.title.trim().chars().take(160).collect();
    if x.title.is_empty() {
        return Err(AppError::other("Titre de séance vide."));
    }
    if !KINDS.contains(&x.kind.as_str()) {
        x.kind = "revision".into();
    }
    Ok(x)
}

// ---------------------------------------------------------------------------
// Génération du planning par l'IA
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct PlanOptions {
    /// Aujourd'hui, date locale de l'appareil (AAAA-MM-JJ).
    pub today: String,
    /// Temps de travail visé par jour (minutes).
    #[serde(default = "default_minutes")]
    pub minutes_per_day: i64,
    /// Jours de repos (0 = lundi … 6 = dimanche).
    #[serde(default)]
    pub days_off: Vec<i64>,
    /// Heure habituelle de début (HH:MM), facultative.
    #[serde(default)]
    pub preferred_start: Option<String>,
    /// Consignes libres (« pas le mercredi soir », « je bloque sur l'ECG »…).
    #[serde(default)]
    pub notes: Option<String>,
}

fn default_minutes() -> i64 {
    120
}

/// État de l'étudiant envoyé à l'IA : examens, progression par matière, exercices corrigés.
fn context_for_plan(conn: &Connection, today: i64, opts: &PlanOptions) -> AppResult<(String, Vec<Exam>, i64)> {
    let exams: Vec<Exam> = list_exams(conn)?.into_iter().filter(|e| parse_date(&e.date).is_some_and(|d| d >= today)).collect();
    if exams.is_empty() {
        return Err(AppError::other("Ajoute au moins un examen à venir pour générer un planning."));
    }
    let last = exams.iter().filter_map(|e| parse_date(&e.date)).max().unwrap_or(today);
    let horizon = (last - today).clamp(1, MAX_HORIZON_DAYS);
    let folders: HashMap<String, String> = {
        let mut s = conn.prepare("SELECT id, name FROM folders")?;
        let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    let dash = study::dashboard(conn)?;

    let mut out = format!(
        "Aujourd'hui : {} ({}). Planifier jusqu'au {} inclus.\nTemps visé : {} minutes par jour. Jours de repos : {}.\n",
        format_date(today),
        WEEKDAYS[weekday(today) as usize],
        format_date(today + horizon),
        opts.minutes_per_day.clamp(15, 720),
        if opts.days_off.is_empty() {
            "aucun".to_string()
        } else {
            opts.days_off.iter().filter_map(|d| WEEKDAYS.get(*d as usize)).copied().collect::<Vec<_>>().join(", ")
        }
    );
    if let Some(t) = opts.preferred_start.as_deref().filter(|t| valid_time(t)) {
        out.push_str(&format!("Heure habituelle de début : {t}.\n"));
    }
    if let Some(n) = opts.notes.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        out.push_str(&format!("Consignes de l'étudiant : {n}\n"));
    }
    out.push_str("\n<examens>\n");
    for e in &exams {
        let d = parse_date(&e.date).unwrap_or(today);
        let subject = e.folder_id.as_ref().and_then(|f| folders.get(f)).map(String::as_str).unwrap_or("—");
        out.push_str(&format!(
            "- id={} | {} | matière : {} | le {} ({}, J-{}) | importance {}/3{}\n",
            e.id,
            e.title,
            subject,
            e.date,
            WEEKDAYS[weekday(d) as usize],
            d - today,
            e.importance.clamp(1, 3),
            e.notes.as_deref().map(|n| format!(" | notes : {n}")).unwrap_or_default()
        ));
    }
    out.push_str("</examens>\n\n<progression>\n");
    out.push_str(&format!(
        "Global : {} cartes dont {} à revoir aujourd'hui et {} maîtrisées ; rétention 30 j : {} ; moyenne QCM : {}.\n",
        dash.cards_total,
        dash.cards_due,
        dash.cards_mastered,
        dash.retention_30d.map(|r| format!("{:.0} %", r * 100.0)).unwrap_or_else(|| "—".into()),
        dash.quiz_avg.map(|r| format!("{:.0} %", r * 100.0)).unwrap_or_else(|| "—".into()),
    ));
    for s in &dash.subjects {
        out.push_str(&format!(
            "- {} (folder_id={}) : {} cartes, {} à revoir, {} maîtrisées ; QCM : {} réponses, moyenne {}\n",
            s.name,
            s.folder_id,
            s.cards,
            s.due,
            s.mastered,
            s.quiz_answers,
            s.quiz_avg.map(|r| format!("{:.0} %", r * 100.0)).unwrap_or_else(|| "—".into())
        ));
    }
    let mut stmt = conn.prepare(
        "SELECT e.title, COALESCE(f.name, '—'), e.score FROM exercise_sets e LEFT JOIN folders f ON f.id = e.folder_id
         WHERE e.score IS NOT NULL ORDER BY e.corrected_at DESC LIMIT 15",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?)))?;
    for r in rows {
        let (t, f, sc) = r?;
        out.push_str(&format!("- Exercices « {t} » ({f}) : {sc:.1}/20\n"));
    }
    out.push_str("</progression>\n");
    Ok((out, exams, horizon))
}

/// Ne garde que les séances valides (dates dans l'horizon, examens et dossiers connus).
pub fn validate_sessions(raw: &Value, today: i64, horizon: i64, exams: &[Exam], folders: &HashSet<String>) -> Vec<PlanSession> {
    let exam_ids: HashMap<&str, &Exam> = exams.iter().map(|e| (e.id.as_str(), e)).collect();
    let mut out = Vec::new();
    for s in raw["sessions"].as_array().into_iter().flatten() {
        let Some(date) = s["date"].as_str() else { continue };
        let Some(d) = parse_date(date) else { continue };
        if d < today || d > today + horizon {
            continue;
        }
        let title: String = s["title"].as_str().unwrap_or("").trim().chars().take(160).collect();
        if title.is_empty() {
            continue;
        }
        let exam = s["exam_id"].as_str().and_then(|id| exam_ids.get(id)).copied();
        // Pas de révision d'un examen le jour d'après celui-ci.
        if exam.and_then(|e| parse_date(&e.date)).is_some_and(|ed| d > ed) {
            continue;
        }
        let folder = s["folder_id"]
            .as_str()
            .filter(|f| folders.contains(*f))
            .map(str::to_string)
            .or_else(|| exam.and_then(|e| e.folder_id.clone()));
        let kind = s["kind"].as_str().filter(|k| KINDS.contains(k)).unwrap_or("revision");
        out.push(PlanSession {
            id: new_id("ses"),
            exam_id: exam.map(|e| e.id.clone()),
            folder_id: folder,
            date: format_date(d),
            start: s["start"].as_str().filter(|t| valid_time(t)).map(str::to_string),
            minutes: s["minutes"].as_i64().unwrap_or(45).clamp(10, 240),
            title,
            kind: kind.into(),
            details: s["details"].as_str().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().take(400).collect()),
            done: false,
            source: "ia".into(),
            created_at: now_ms(),
        });
    }
    out
}

#[derive(Serialize)]
pub struct GeneratedPlan {
    sessions: Vec<PlanSession>,
    advice: Option<String>,
}

#[tauri::command]
pub async fn generate_plan(app: AppHandle, options: PlanOptions) -> AppResult<GeneratedPlan> {
    let state = st(&app);
    let (s, keys) = load_ctx(state)?;
    let today = parse_date(&options.today).ok_or_else(|| AppError::other("Date du jour invalide."))?;
    let (context, exams, horizon) = {
        let conn = state.db()?;
        context_for_plan(&conn, today, &options)?
    };
    let (provider, model) = pick_generator(&s, &keys, 0, false, false);
    let msgs = vec![ChatMsg::user(format!("{}\n\n{context}", prompts::PLAN_PROMPT))];
    let mut call = Call::new(&s, &keys, provider, model, None, &msgs);
    call.max_tokens = 16_000;
    let (text, usage) = collect(&state.ctx, &call).await?;
    record_usage(&app, &s, STUDIO_USAGE_ID, None, "planning", provider, model, usage);
    let json = extract_json(&text)?;

    let conn = state.db()?;
    let folders: HashSet<String> = {
        let mut st = conn.prepare("SELECT id FROM folders")?;
        let rows = st.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<_, _>>()?
    };
    let sessions = validate_sessions(&json, today, horizon, &exams, &folders);
    if sessions.is_empty() {
        return Err(AppError::other("L'IA n'a proposé aucune séance exploitable. Réessaie."));
    }
    // On remplace les séances IA à venir non faites ; les tiennes et celles déjà faites restent.
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM plan_sessions WHERE source = 'ia' AND done = 0 AND date >= ?1", [format_date(today)])?;
    for x in &sessions {
        insert_session(&tx, x)?;
    }
    tx.commit()?;
    Ok(GeneratedPlan { sessions, advice: json["advice"].as_str().map(str::to_string) })
}

// ---------------------------------------------------------------------------
// Commandes : examens et séances
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_exams_cmd(state: State<'_, AppState>) -> AppResult<Vec<Exam>> {
    list_exams(&*state.db()?)
}

#[tauri::command]
pub fn save_exam(state: State<'_, AppState>, exam: Exam) -> AppResult<Exam> {
    let mut e = exam;
    if parse_date(&e.date).is_none() {
        return Err(AppError::other("Date d'examen invalide."));
    }
    e.title = e.title.trim().chars().take(160).collect();
    if e.title.is_empty() {
        return Err(AppError::other("Donne un nom à l'examen."));
    }
    e.importance = e.importance.clamp(1, 3);
    if e.id.is_empty() {
        e.id = new_id("exam");
        e.created_at = now_ms();
    }
    state.db()?.execute(
        "INSERT INTO exams (id, title, folder_id, date, importance, notes, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, folder_id = excluded.folder_id, date = excluded.date,
           importance = excluded.importance, notes = excluded.notes",
        params![e.id, e.title, e.folder_id, e.date, e.importance, e.notes, e.created_at],
    )?;
    Ok(e)
}

#[tauri::command]
pub fn delete_exam(state: State<'_, AppState>, exam_id: String) -> AppResult<()> {
    let conn = state.db()?;
    conn.execute("DELETE FROM plan_sessions WHERE exam_id = ?1 AND done = 0", [&exam_id])?;
    conn.execute("DELETE FROM exams WHERE id = ?1", [&exam_id])?;
    Ok(())
}

#[tauri::command]
pub fn list_plan(state: State<'_, AppState>, from: String, to: String) -> AppResult<Vec<PlanSession>> {
    sessions_between(&*state.db()?, &from, &to)
}

#[tauri::command]
pub fn save_session(state: State<'_, AppState>, session: PlanSession) -> AppResult<PlanSession> {
    let mut x = clean_session(session)?;
    let conn = state.db()?;
    if x.id.is_empty() {
        x.id = new_id("ses");
        x.created_at = now_ms();
        x.source = "user".into();
        insert_session(&conn, &x)?;
    } else {
        conn.execute(
            "UPDATE plan_sessions SET date = ?2, start = ?3, minutes = ?4, title = ?5, kind = ?6, details = ?7, done = ?8, folder_id = ?9 WHERE id = ?1",
            params![x.id, x.date, x.start, x.minutes, x.title, x.kind, x.details, x.done as i64, x.folder_id],
        )?;
    }
    Ok(x)
}

#[tauri::command]
pub fn set_session_done(state: State<'_, AppState>, session_id: String, done: bool) -> AppResult<()> {
    state.db()?.execute("UPDATE plan_sessions SET done = ?2 WHERE id = ?1", params![session_id, done as i64])?;
    Ok(())
}

#[tauri::command]
pub fn delete_session(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
    state.db()?.execute("DELETE FROM plan_sessions WHERE id = ?1", [session_id])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Pomodoro
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct PomodoroStats {
    today_minutes: i64,
    today_count: i64,
    week_minutes: i64,
    /// Jours consécutifs avec au moins un Pomodoro terminé (jusqu'à aujourd'hui ou hier).
    streak_days: i64,
    by_day: Vec<(String, i64)>,
}

pub fn pomodoro_stats(conn: &Connection, today: i64) -> AppResult<PomodoroStats> {
    let from = format_date(today - 59);
    let mut s = conn.prepare("SELECT day, SUM(minutes), COUNT(*) FROM pomodoros WHERE day >= ?1 GROUP BY day")?;
    let rows: Vec<(String, i64, i64)> = s.query_map([&from], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
    let map: HashMap<i64, (i64, i64)> = rows.iter().filter_map(|(d, m, c)| parse_date(d).map(|d| (d, (*m, *c)))).collect();
    let (today_minutes, today_count) = map.get(&today).copied().unwrap_or((0, 0));
    let week_minutes = (0..7).filter_map(|i| map.get(&(today - i))).map(|(m, _)| m).sum();
    let mut streak = 0;
    let mut d = if map.contains_key(&today) { today } else { today - 1 };
    while map.contains_key(&d) {
        streak += 1;
        d -= 1;
    }
    let by_day = (0..14).rev().map(|i| (format_date(today - i), map.get(&(today - i)).map(|x| x.0).unwrap_or(0))).collect();
    Ok(PomodoroStats { today_minutes, today_count, week_minutes, streak_days: streak, by_day })
}

#[tauri::command]
pub fn log_pomodoro(
    state: State<'_, AppState>,
    day: String,
    minutes: i64,
    label: Option<String>,
    folder_id: Option<String>,
    session_id: Option<String>,
) -> AppResult<PomodoroStats> {
    let today = parse_date(&day).ok_or_else(|| AppError::other("Date invalide."))?;
    let conn = state.db()?;
    conn.execute(
        "INSERT INTO pomodoros (id, day, minutes, label, folder_id, session_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![new_id("pomo"), format_date(today), minutes.clamp(1, 180), label, folder_id, session_id, now_ms()],
    )?;
    pomodoro_stats(&conn, today)
}

#[tauri::command]
pub fn get_pomodoro_stats(state: State<'_, AppState>, day: String) -> AppResult<PomodoroStats> {
    let today = parse_date(&day).ok_or_else(|| AppError::other("Date invalide."))?;
    pomodoro_stats(&*state.db()?, today)
}

// ---------------------------------------------------------------------------
// Rappels (notifications Windows), même fenêtre réduite dans la barre des tâches
// ---------------------------------------------------------------------------

fn notify(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Toutes les 30 s : séance qui commence maintenant ; chaque jour vers 8 h : examens à J-1, J-3, J-7.
pub fn start_reminders(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut sent: HashSet<String> = HashSet::new();
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let now = chrono::Local::now();
            let today_s = now.format("%Y-%m-%d").to_string();
            let hhmm = now.format("%H:%M").to_string();
            let Some(today) = parse_date(&today_s) else { continue };
            let state = app.state::<AppState>();
            let Ok(conn) = state.db() else { continue };
            if !settings::load(&conn).map(|s| s.notifications_enabled).unwrap_or(true) {
                continue;
            }
            let mut to_send: Vec<(String, String, String)> = Vec::new();
            if let Ok(list) = sessions_between(&conn, &today_s, &today_s) {
                for x in list.into_iter().filter(|x| !x.done && x.start.as_deref() == Some(hhmm.as_str())) {
                    to_send.push((format!("ses-{}", x.id), "C'est l'heure de réviser".into(), format!("{} · {} min", x.title, x.minutes)));
                }
            }
            if now.format("%H").to_string().parse::<u32>().unwrap_or(0) >= 8 {
                if let Ok(exams) = list_exams(&conn) {
                    for e in exams {
                        let Some(d) = parse_date(&e.date) else { continue };
                        let left = d - today;
                        if matches!(left, 1 | 3 | 7) {
                            let when = if left == 1 { "demain".to_string() } else { format!("dans {left} jours") };
                            to_send.push((format!("exam-{}-{today}", e.id), format!("{} {when}", e.title), "Ouvre Claudio pour voir ton planning de révision.".into()));
                        }
                    }
                }
            }
            drop(conn);
            for (key, title, body) in to_send {
                if sent.insert(key) {
                    notify(&app, &title, &body);
                }
            }
            if sent.len() > 5_000 {
                sent.clear();
            }
        }
    });
}

/// Notification envoyée par l'interface (fin de Pomodoro), quand l'app de bureau l'émet elle-même.
#[tauri::command]
pub fn notify_now(app: AppHandle, title: String, body: String) -> AppResult<()> {
    notify(&app, &title, &body);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_round_trip() {
        for s in ["1970-01-01", "2000-02-29", "2026-12-15", "2027-03-01"] {
            assert_eq!(format_date(parse_date(s).unwrap()), s);
        }
        assert_eq!(parse_date("1970-01-01"), Some(0));
        assert_eq!(parse_date("2026-02-30"), None);
        assert_eq!(parse_date("2026-13-01"), None);
        // 15 décembre 2026 : un mardi (lundi = 0).
        assert_eq!(weekday(parse_date("2026-12-15").unwrap()), 1);
    }

    #[test]
    fn time_validation() {
        assert!(valid_time("08:30"));
        assert!(valid_time("23:59"));
        assert!(!valid_time("24:00"));
        assert!(!valid_time("8:30"));
    }
}
