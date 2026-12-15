//! Client streaming pour l'API Messages d'Anthropic, avec Prompt Caching.
//! https://docs.claude.com/en/api/messages-streaming
//! https://docs.claude.com/en/docs/build-with-claude/prompt-caching
//!
//! Note : le prompt caching est disponible pour tous depuis fin 2024 ; l'ancien en-tête
//! `anthropic-beta: prompt-caching-2024-07-31` n'est plus nécessaire, seul `cache_control` compte.

use std::sync::atomic::AtomicBool;

use futures_util::StreamExt;
use serde_json::{json, Value};

use super::{cancellable, check_status, ModelInfo, Role, StreamRequest, Usage};
use crate::error::{AppError, AppResult};
use crate::sse::{SseEvent, SseParser};

const BASE: &str = "https://api.anthropic.com/v1";
const VERSION: &str = "2023-06-01";

fn cache_control() -> Value {
    json!({ "type": "ephemeral" })
}

/// Construit le corps de la requête.
///
/// Stratégie de cache (2 points de cache sur 4 autorisés) :
/// 1. le prompt système ;
/// 2. le DERNIER message de l'historique (la réponse précédente), qui est stable d'un tour à
///    l'autre — contrairement au message courant, qui peut contenir des extraits FTS5 variables.
///    Au tour suivant, tout le préfixe jusque-là est relu depuis le cache (−90 à −95 %).
///
/// En dessous du minimum de l'API (~1 024 tokens selon le modèle), `cache_control` est ignoré sans erreur.
pub fn build_body(req: &StreamRequest<'_>) -> Value {
    let n = req.messages.len();
    let breakpoint = if req.prompt_cache && n >= 2 { Some(n - 2) } else { None };

    let messages: Vec<Value> = req
        .messages
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let role = if m.role == Role::User { "user" } else { "assistant" };
            let mut blocks: Vec<Value> = m
                .images
                .iter()
                .map(|img| {
                    json!({
                        "type": "image",
                        "source": { "type": "base64", "media_type": img.media_type, "data": img.data },
                    })
                })
                .collect();
            let mut text = json!({ "type": "text", "text": m.content });
            if Some(i) == breakpoint {
                text["cache_control"] = cache_control();
            }
            blocks.push(text);
            if blocks.len() == 1 && Some(i) != breakpoint {
                json!({ "role": role, "content": m.content })
            } else {
                json!({ "role": role, "content": blocks })
            }
        })
        .collect();

    let mut body = json!({
        "model": req.model,
        "max_tokens": req.max_tokens,
        "stream": true,
        "messages": messages,
    });
    if let Some(sys) = req.system.filter(|s| !s.trim().is_empty()) {
        body["system"] = if req.prompt_cache {
            json!([{ "type": "text", "text": sys, "cache_control": cache_control() }])
        } else {
            json!(sys)
        };
    }
    body
}

pub async fn stream<F: FnMut(&str)>(
    client: &reqwest::Client,
    req: &StreamRequest<'_>,
    cancel: &AtomicBool,
    out: &mut String,
    mut on_delta: F,
) -> AppResult<Usage> {
    let send = client
        .post(format!("{BASE}/messages"))
        .header("x-api-key", req.api_key)
        .header("anthropic-version", VERSION)
        .json(&build_body(req))
        .send();
    let resp = check_status(cancellable(send, cancel).await??, "Anthropic").await?;

    let bytes = resp.bytes_stream();
    tokio::pin!(bytes);
    let mut parser = SseParser::default();
    let mut usage = Usage::default();

    while let Some(chunk) = cancellable(bytes.next(), cancel).await? {
        for ev in parser.push(&chunk?) {
            if handle(&ev, out, &mut usage, &mut on_delta)? {
                return Ok(usage);
            }
        }
    }
    if let Some(ev) = parser.finish() {
        handle(&ev, out, &mut usage, &mut on_delta)?;
    }
    Ok(usage)
}

fn read_usage(u: &Value, usage: &mut Usage) {
    let get = |k: &str| u[k].as_u64();
    if let Some(v) = get("input_tokens") {
        usage.input = usage.input.max(v);
    }
    if let Some(v) = get("cache_read_input_tokens") {
        usage.cache_read = usage.cache_read.max(v);
    }
    if let Some(v) = get("cache_creation_input_tokens") {
        usage.cache_write = usage.cache_write.max(v);
    }
    if let Some(v) = get("output_tokens") {
        usage.output = usage.output.max(v); // cumulatif dans message_delta
    }
}

/// Renvoie `true` quand le message est terminé.
fn handle<F: FnMut(&str)>(ev: &SseEvent, out: &mut String, usage: &mut Usage, on_delta: &mut F) -> AppResult<bool> {
    let Ok(v) = serde_json::from_str::<Value>(&ev.data) else {
        return Ok(false);
    };
    match v["type"].as_str().unwrap_or_default() {
        "message_start" => read_usage(&v["message"]["usage"], usage),
        "content_block_delta" => {
            if v["delta"]["type"] == "text_delta" {
                if let Some(t) = v["delta"]["text"].as_str() {
                    out.push_str(t);
                    on_delta(t);
                }
            }
        }
        "message_delta" => {
            read_usage(&v["usage"], usage);
            if v["delta"]["stop_reason"] == "max_tokens" {
                let note = "\n\n> ⚠️ Réponse tronquée : limite de tokens atteinte (voir Paramètres).";
                out.push_str(note);
                on_delta(note);
            }
        }
        "message_stop" => return Ok(true),
        "error" => {
            return Err(AppError::Api(format!(
                "Anthropic : {}",
                v["error"]["message"].as_str().unwrap_or("erreur inconnue pendant le streaming")
            )))
        }
        _ => {}
    }
    Ok(false)
}

/// Sert à la fois de test de clé et de source pour la liste des modèles.
pub async fn list_models(client: &reqwest::Client, key: &str) -> AppResult<Vec<ModelInfo>> {
    let resp = client
        .get(format!("{BASE}/models?limit=100"))
        .header("x-api-key", key)
        .header("anthropic-version", VERSION)
        .send()
        .await?;
    let v: Value = check_status(resp, "Anthropic").await?.json().await?;
    Ok(v["data"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    let id = m["id"].as_str()?.to_string();
                    let display_name = m["display_name"].as_str().unwrap_or(&id).to_string();
                    Some(ModelInfo { id, display_name })
                })
                .collect()
        })
        .unwrap_or_default())
}
