//! Exercices interactifs : série progressive générée depuis le cours, réponses en texte ou en photo
//! (copie manuscrite), correction complète par l'IA avec bilan et plan recommandé.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::db::now_ms;
use crate::error::{AppError, AppResult};
use crate::orchestrator::{call_provider, new_id, record_usage, st, Call};
use crate::prompts;
use crate::providers::{ChatMsg, ImageData, Provider};
use crate::state::AppState;
use crate::study::{generate_json, load_ctx, GenDelta, GenDone, GenSource, EV_GEN, EV_GEN_DONE, STUDIO_USAGE_ID};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS exercise_sets (
    id           TEXT PRIMARY KEY,
    folder_id    TEXT,
    pdf_id       TEXT,
    note_id      TEXT,
    title        TEXT NOT NULL,
    context_json TEXT NOT NULL DEFAULT '{}',
    data_json    TEXT NOT NULL,
    answers_json TEXT,
    correction   TEXT,
    score        REAL,
    created_at   INTEGER NOT NULL,
    corrected_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_exercise_sets_folder ON exercise_sets(folder_id);
";

/// Nombre maximal de photos envoyées pour une correction (limite des modèles multimodaux).
const MAX_PHOTOS: usize = 20;

/// Réponses du « diagnostic de contexte » posé avant la série.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ExerciseContext {
    /// "avec" | "sans"
    #[serde(default)]
    pub with_course: String,
    /// Durée imposée en minutes (0 ou absent = pas de limite).
    #[serde(default)]
    pub minutes: Option<u32>,
    /// "premiere" | "revision" | "finale"
    #[serde(default)]
    pub stage: String,
    /// Échéance ou objectif libre (« partiel dans 10 jours »…).
    #[serde(default)]
    pub goal: Option<String>,
}

impl ExerciseContext {
    pub fn describe(&self) -> String {
        let course = if self.with_course == "avec" { "avec le cours sous les yeux" } else { "sans le cours, de mémoire" };
        let time = match self.minutes.filter(|m| *m > 0) {
            Some(m) => format!("en temps limité ({m} minutes pour la série)"),
            None => "sans limite de temps".into(),
        };
        let stage = match self.stage.as_str() {
            "premiere" => "première fois sur ce chapitre",
            "finale" => "révision finale avant l'examen",
            _ => "révision en cours",
        };
        let goal = self.goal.as_deref().map(str::trim).filter(|g| !g.is_empty()).map(|g| format!(" ; objectif : {g}")).unwrap_or_default();
        format!("{course}, {time}, {stage}{goal}")
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ExerciseAnswer {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub images: Vec<ImageData>,
}

#[derive(Debug, Serialize)]
pub struct ExerciseSet {
    pub id: String,
    pub folder_id: Option<String>,
    pub pdf_id: Option<String>,
    pub note_id: Option<String>,
    pub title: String,
    pub context: Value,
    pub data: Value,
    pub answers: Option<Value>,
    pub correction: Option<String>,
    pub score: Option<f64>,
    pub created_at: i64,
    pub corrected_at: Option<i64>,
}

const COLS: &str = "id, folder_id, pdf_id, note_id, title, context_json, data_json, answers_json, correction, score, created_at, corrected_at";

fn from_row(r: &Row) -> rusqlite::Result<ExerciseSet> {
    let json = |s: String| serde_json::from_str::<Value>(&s).unwrap_or(Value::Null);
    Ok(ExerciseSet {
        id: r.get(0)?,
        folder_id: r.get(1)?,
        pdf_id: r.get(2)?,
        note_id: r.get(3)?,
        title: r.get(4)?,
        context: json(r.get(5)?),
        data: json(r.get(6)?),
        answers: r.get::<_, Option<String>>(7)?.map(json),
        correction: r.get(8)?,
        score: r.get(9)?,
        created_at: r.get(10)?,
        corrected_at: r.get(11)?,
    })
}

pub fn get_set(conn: &Connection, id: &str) -> AppResult<Option<ExerciseSet>> {
    Ok(conn.query_row(&format!("SELECT {COLS} FROM exercise_sets WHERE id = ?1"), [id], from_row).optional()?)
}

/// Lit « Note globale : 14,5/20 » dans la correction.
pub fn parse_score(text: &str) -> Option<f64> {
    let lower = text.to_lowercase();
    let at = lower.find("note globale")?;
    let rest = text[at..].replace("/ 20", "/20");
    let slash = rest.find("/20")?;
    let before = &rest[..slash];
    let num: String = before
        .chars()
        .rev()
        .skip_while(|c| c.is_whitespace() || *c == '*')
        .take_while(|c| c.is_ascii_digit() || *c == ',' || *c == '.')
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let v: f64 = num.replace(',', ".").parse().ok()?;
    (0.0..=20.0).contains(&v).then_some(v)
}

/// Copie de l'étudiant mise en forme pour le correcteur ; les photos sont jointes dans l'ordre annoncé.
fn build_copy(data: &Value, answers: &[ExerciseAnswer]) -> (String, Vec<ImageData>) {
    let mut text = String::new();
    let mut images = Vec::new();
    let exercises = data["exercises"].as_array().cloned().unwrap_or_default();
    for (i, ex) in exercises.iter().enumerate() {
        let n = i + 1;
        let ans = answers.get(i).cloned().unwrap_or_default();
        text.push_str(&format!(
            "\n<exercice numero=\"{n}\" niveau=\"{}\" points=\"{}\">\n<titre>{}</titre>\n<enonce>\n{}\n</enonce>\n<solution_modele>\n{}\n</solution_modele>\n<bareme>\n{}\n</bareme>\n",
            ex["level"].as_u64().unwrap_or(1),
            ex["points"].as_f64().unwrap_or(4.0),
            ex["title"].as_str().unwrap_or(""),
            ex["statement"].as_str().unwrap_or(""),
            ex["solution"].as_str().unwrap_or(""),
            ex["rubric"].as_str().unwrap_or(""),
        ));
        let answer = ans.text.trim();
        text.push_str(&format!(
            "<reponse_etudiant>\n{}\n</reponse_etudiant>\n",
            if answer.is_empty() { "(pas de réponse écrite)" } else { answer }
        ));
        let mut photos = Vec::new();
        for img in ans.images {
            if images.len() >= MAX_PHOTOS {
                break;
            }
            images.push(img);
            photos.push(images.len().to_string());
        }
        if !photos.is_empty() {
            text.push_str(&format!("<photos_jointes>images n° {} (copie manuscrite de cet exercice)</photos_jointes>\n", photos.join(", ")));
        }
        text.push_str("</exercice>\n");
    }
    (text, images)
}

// ---------------------------------------------------------------------------
// Commandes
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn generate_exercises(app: AppHandle, source: GenSource, count: Option<u32>, context: ExerciseContext) -> AppResult<ExerciseSet> {
    let count = count.unwrap_or(8).clamp(3, 20);
    let (json, gathered) = generate_json(&app, &source, prompts::exercises_prompt(count, &context.describe())).await?;
    if json["exercises"].as_array().map(|a| a.is_empty()).unwrap_or(true) {
        return Err(AppError::other("L'IA n'a renvoyé aucun exercice."));
    }
    let id = new_id("exo");
    let title = json["title"]
        .as_str()
        .filter(|t| !t.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Exercices — {}", gathered.title));
    let conn = st(&app).db()?;
    conn.execute(
        "INSERT INTO exercise_sets (id, folder_id, pdf_id, note_id, title, context_json, data_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            gathered.folder_id,
            source.pdf_id,
            source.note_id,
            title,
            serde_json::to_string(&context).unwrap_or_else(|_| "{}".into()),
            json.to_string(),
            now_ms()
        ],
    )?;
    get_set(&conn, &id)?.ok_or_else(|| AppError::other("série introuvable"))
}

#[tauri::command]
pub fn list_exercise_sets(state: State<'_, AppState>) -> AppResult<Vec<ExerciseSet>> {
    let conn = state.db()?;
    let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM exercise_sets ORDER BY created_at DESC"))?;
    let rows = stmt.query_map([], from_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub fn get_exercise_set(state: State<'_, AppState>, set_id: String) -> AppResult<Option<ExerciseSet>> {
    get_set(&*state.db()?, &set_id)
}

#[tauri::command]
pub fn delete_exercise_set(state: State<'_, AppState>, set_id: String) -> AppResult<()> {
    state.db()?.execute("DELETE FROM exercise_sets WHERE id = ?1", [set_id])?;
    Ok(())
}

/// Brouillon (sauvegarde automatique pendant que l'étudiant répond).
#[tauri::command]
pub fn save_exercise_answers(state: State<'_, AppState>, set_id: String, answers: Vec<ExerciseAnswer>) -> AppResult<()> {
    let json = serde_json::to_string(&answers)?;
    state.db()?.execute("UPDATE exercise_sets SET answers_json = ?2 WHERE id = ?1", params![set_id, json])?;
    Ok(())
}

/// Recommencer la série : efface réponses et correction.
#[tauri::command]
pub fn reset_exercise_set(state: State<'_, AppState>, set_id: String) -> AppResult<()> {
    state.db()?.execute(
        "UPDATE exercise_sets SET answers_json = NULL, correction = NULL, score = NULL, corrected_at = NULL WHERE id = ?1",
        [set_id],
    )?;
    Ok(())
}

/// Envoie toute la copie pour correction. Streaming via `claudio:gen` (job_id = id de la série).
#[tauri::command]
pub async fn correct_exercises(app: AppHandle, state: State<'_, AppState>, set_id: String, answers: Vec<ExerciseAnswer>) -> AppResult<()> {
    let (s, keys) = load_ctx(&state)?;
    let set = {
        let conn = state.db()?;
        let json = serde_json::to_string(&answers)?;
        conn.execute("UPDATE exercise_sets SET answers_json = ?2 WHERE id = ?1", params![set_id, json])?;
        get_set(&conn, &set_id)?.ok_or_else(|| AppError::other("Série introuvable."))?
    };
    let context: ExerciseContext = serde_json::from_value(set.context.clone()).unwrap_or_default();
    let (copy, images) = build_copy(&set.data, &answers);
    let has_photos = !images.is_empty();

    // Claude d'abord : meilleur correcteur et lit les photos en mode abonnement ; Gemini en secours.
    let order = [(Provider::Claude, s.claude_model.clone()), (Provider::Gemini, s.gemini_model_for_backend().to_string())];
    let (provider, model) = order
        .iter()
        .find(|(p, _)| keys.get(*p).is_ok())
        .cloned()
        .ok_or_else(|| AppError::other("Connecte au moins une IA (abonnement ou clé API) pour corriger."))?;

    let cancel = state.register(&set_id);
    tauri::async_runtime::spawn(async move {
        let state = st(&app);
        let user = format!(
            "{}\n\n<copie titre=\"{}\">{copy}</copie>{}",
            prompts::exercise_correction_prompt(&context.describe()),
            set.title,
            if has_photos { "\n\nLes photos jointes sont numérotées dans l'ordre d'apparition." } else { "" }
        );
        let msgs = vec![ChatMsg::user(user).with_images(images)];
        let mut call = Call::new(&s, &keys, provider, &model, Some(prompts::MEDICAL_SYSTEM_PROMPT), &msgs);
        call.max_tokens = s.max_tokens.max(16_000);
        let mut out = String::new();
        let job_id = set_id.as_str();
        let result = call_provider(&state.ctx, &call, cancel.as_ref(), &mut out, |d| {
            let _ = app.emit(EV_GEN, GenDelta { job_id, delta: d });
        })
        .await;
        let error = match result {
            Ok(usage) => {
                record_usage(&app, &s, STUDIO_USAGE_ID, None, "correction", provider, &model, usage);
                None
            }
            Err(e) => Some(e.to_string()),
        };
        if !out.trim().is_empty() {
            if let Ok(conn) = state.db() {
                let _ = conn.execute(
                    "UPDATE exercise_sets SET correction = ?2, score = ?3, corrected_at = ?4 WHERE id = ?1",
                    params![set_id, out, parse_score(&out), now_ms()],
                );
            }
        }
        state.unregister(&set_id);
        let _ = app.emit(EV_GEN_DONE, GenDone { job_id: &set_id, error, model: &model });
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_parsing() {
        assert_eq!(parse_score("## Note globale : 14,5/20\n"), Some(14.5));
        assert_eq!(parse_score("## Note globale : **12 / 20**"), Some(12.0));
        assert_eq!(parse_score("**Note globale** : 9/20"), Some(9.0));
        assert_eq!(parse_score("rien"), None);
    }

    #[test]
    fn copy_numbers_photos() {
        let data: Value = serde_json::from_str(r#"{"exercises":[{"title":"A","statement":"s","level":1,"points":4},{"title":"B","statement":"t","level":5,"points":8}]}"#).unwrap();
        let img = ImageData { media_type: "image/jpeg".into(), data: "x".into() };
        let answers = vec![
            ExerciseAnswer { text: "réponse".into(), images: vec![] },
            ExerciseAnswer { text: String::new(), images: vec![img.clone(), img] },
        ];
        let (text, images) = build_copy(&data, &answers);
        assert_eq!(images.len(), 2);
        assert!(text.contains("images n° 1, 2"));
        assert!(text.contains("(pas de réponse écrite)"));
    }
}
