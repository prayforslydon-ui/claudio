//! Client streaming pour l'API Gemini (Google AI Studio), avec Context Caching explicite.
//! https://ai.google.dev/api/generate-content#method:-models.streamgeneratecontent
//! https://ai.google.dev/gemini-api/docs/caching
//!
//! Les modèles Gemini récents appliquent aussi un cache IMPLICITE automatique : il est
//! visible dans `usageMetadata.cachedContentTokenCount`, qu'on remonte dans `Usage::cache_read`.

use std::sync::atomic::AtomicBool;

use futures_util::StreamExt;
use serde_json::{json, Value};

use super::{cancellable, check_status, ChatMsg, ModelInfo, Role, StreamRequest, Usage};
use crate::error::{AppError, AppResult};
use crate::sse::{SseEvent, SseParser};

const BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

fn model_path(model: &str) -> String {
    let m = model.trim();
    if m.starts_with("models/") {
        m.to_string()
    } else {
        format!("models/{m}")
    }
}

fn contents(messages: &[ChatMsg]) -> Vec<Value> {
    messages
        .iter()
        .map(|m| {
            let mut parts: Vec<Value> = m
                .images
                .iter()
                .map(|img| json!({ "inlineData": { "mimeType": img.media_type, "data": img.data } }))
                .collect();
            parts.push(json!({ "text": m.content }));
            json!({
                "role": if m.role == Role::User { "user" } else { "model" },
                "parts": parts,
            })
        })
        .collect()
}

fn system_instruction(sys: &str) -> Value {
    json!({ "parts": [{ "text": sys }] })
}

pub async fn stream<F: FnMut(&str)>(
    client: &reqwest::Client,
    req: &StreamRequest<'_>,
    cancel: &AtomicBool,
    out: &mut String,
    mut on_delta: F,
) -> AppResult<Usage> {
    // Pas de maxOutputTokens : sur les modèles « thinking », le budget inclut la réflexion
    // et une limite basse tronque la réponse visible. On garde la valeur par défaut du modèle.
    let mut body = json!({ "contents": contents(req.messages) });
    match req.cached_content {
        // Avec un cache explicite, le système est déjà dans le cache : l'API refuse qu'on le renvoie.
        Some(name) => body["cachedContent"] = json!(name),
        None => {
            if let Some(sys) = req.system.filter(|s| !s.trim().is_empty()) {
                body["systemInstruction"] = system_instruction(sys);
            }
        }
    }

    let url = format!("{BASE}/{}:streamGenerateContent?alt=sse", model_path(req.model));
    let send = client.post(url).header("x-goog-api-key", req.api_key).json(&body).send();
    let resp = check_status(cancellable(send, cancel).await??, "Gemini").await?;

    let bytes = resp.bytes_stream();
    tokio::pin!(bytes);
    let mut parser = SseParser::default();
    let mut usage = Usage::default();

    while let Some(chunk) = cancellable(bytes.next(), cancel).await? {
        for ev in parser.push(&chunk?) {
            handle(&ev, out, &mut usage, &mut on_delta)?;
        }
    }
    if let Some(ev) = parser.finish() {
        handle(&ev, out, &mut usage, &mut on_delta)?;
    }
    if out.trim().is_empty() {
        return Err(AppError::Api("Gemini : réponse vide.".into()));
    }
    Ok(usage)
}

fn read_usage(u: &Value, usage: &mut Usage) {
    if !u.is_object() {
        return;
    }
    let prompt = u["promptTokenCount"].as_u64().unwrap_or(0);
    let cached = u["cachedContentTokenCount"].as_u64().unwrap_or(0);
    let output = u["candidatesTokenCount"].as_u64().unwrap_or(0) + u["thoughtsTokenCount"].as_u64().unwrap_or(0);
    // promptTokenCount inclut les tokens en cache : on les sépare.
    usage.input = prompt.saturating_sub(cached);
    usage.cache_read = cached;
    usage.output = usage.output.max(output);
}

fn handle<F: FnMut(&str)>(ev: &SseEvent, out: &mut String, usage: &mut Usage, on_delta: &mut F) -> AppResult<()> {
    let Ok(v) = serde_json::from_str::<Value>(&ev.data) else {
        return Ok(());
    };
    if let Some(msg) = v["error"]["message"].as_str() {
        return Err(AppError::Api(format!("Gemini : {msg}")));
    }
    if let Some(reason) = v["promptFeedback"]["blockReason"].as_str() {
        return Err(AppError::Api(format!("Gemini : requête bloquée ({reason}).")));
    }
    read_usage(&v["usageMetadata"], usage);

    let candidate = &v["candidates"][0];
    if let Some(parts) = candidate["content"]["parts"].as_array() {
        for part in parts {
            if part["thought"].as_bool() == Some(true) {
                continue; // résumés de réflexion ignorés
            }
            if let Some(t) = part["text"].as_str() {
                out.push_str(t);
                on_delta(t);
            }
        }
    }
    match candidate["finishReason"].as_str() {
        Some("MAX_TOKENS") => {
            let note = "\n\n> ⚠️ Réponse tronquée : limite de tokens atteinte.";
            out.push_str(note);
            on_delta(note);
        }
        Some(r @ ("SAFETY" | "RECITATION" | "BLOCKLIST" | "PROHIBITED_CONTENT")) if out.trim().is_empty() => {
            return Err(AppError::Api(format!("Gemini : réponse bloquée ({r}).")));
        }
        _ => {}
    }
    Ok(())
}

/// Crée un cache explicite (`cachedContents`) contenant le système + un préfixe d'historique.
/// Renvoie (nom du cache, tokens mis en cache). Échoue si le contenu est sous le minimum
/// du modèle ou si le compte est en offre gratuite : l'appelant retombe alors sur un appel normal.
pub async fn create_cache(
    client: &reqwest::Client,
    key: &str,
    model: &str,
    system: Option<&str>,
    prefix: &[ChatMsg],
    ttl_secs: u64,
) -> AppResult<(String, u64)> {
    let mut body = json!({
        "model": model_path(model),
        "contents": contents(prefix),
        "ttl": format!("{ttl_secs}s"),
        "displayName": "claudio-session",
    });
    if let Some(sys) = system.filter(|s| !s.trim().is_empty()) {
        body["systemInstruction"] = system_instruction(sys);
    }
    let resp = client
        .post(format!("{BASE}/cachedContents"))
        .header("x-goog-api-key", key)
        .json(&body)
        .send()
        .await?;
    let v: Value = check_status(resp, "Gemini (cache)").await?.json().await?;
    let name = v["name"]
        .as_str()
        .ok_or_else(|| AppError::Api("Gemini : création du cache sans nom".into()))?
        .to_string();
    let tokens = v["usageMetadata"]["totalTokenCount"].as_u64().unwrap_or(0);
    Ok((name, tokens))
}

pub async fn list_models(client: &reqwest::Client, key: &str) -> AppResult<Vec<ModelInfo>> {
    let resp = client
        .get(format!("{BASE}/models?pageSize=500"))
        .header("x-goog-api-key", key)
        .send()
        .await?;
    let v: Value = check_status(resp, "Gemini").await?.json().await?;
    let mut models: Vec<ModelInfo> = v["models"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|m| {
                    m["supportedGenerationMethods"]
                        .as_array()
                        .is_some_and(|ms| ms.iter().any(|x| x == "generateContent"))
                })
                .filter_map(|m| {
                    let id = m["name"].as_str()?.trim_start_matches("models/").to_string();
                    // On écarte les variantes non conversationnelles (TTS, image, live, embeddings…).
                    let skip = ["tts", "image", "live", "embedding", "aqa", "audio", "transcribe", "translate"];
                    if !id.starts_with("gemini") || skip.iter().any(|k| id.contains(k)) {
                        return None;
                    }
                    let display_name = m["displayName"].as_str().unwrap_or(&id).to_string();
                    Some(ModelInfo { id, display_name })
                })
                .collect()
        })
        .unwrap_or_default();
    models.sort_by(|a, b| b.id.cmp(&a.id)); // versions récentes en premier
    Ok(models)
}
