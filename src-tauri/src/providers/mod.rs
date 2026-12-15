pub mod anthropic;
pub mod cli;
pub mod gemini;

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Gemini,
}

impl Provider {
    pub fn label(&self) -> &'static str {
        match self {
            Provider::Claude => "Claude",
            Provider::Gemini => "Gemini",
        }
    }
    pub fn key_account(&self) -> &'static str {
        match self {
            Provider::Claude => "anthropic_api_key",
            Provider::Gemini => "gemini_api_key",
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Provider::Claude => "claude",
            Provider::Gemini => "gemini",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    User,
    Assistant,
}

/// Image jointe à un message (capture de zone d'un PDF, schéma, ECG…), encodée en base64.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageData {
    /// ex. "image/png"
    pub media_type: String,
    /// base64 sans préfixe `data:`
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct ChatMsg {
    pub role: Role,
    pub content: String,
    pub images: Vec<ImageData>,
}

impl ChatMsg {
    pub fn user(c: impl Into<String>) -> Self {
        Self { role: Role::User, content: c.into(), images: Vec::new() }
    }
    pub fn assistant(c: impl Into<String>) -> Self {
        Self { role: Role::Assistant, content: c.into(), images: Vec::new() }
    }
    pub fn with_images(mut self, images: Vec<ImageData>) -> Self {
        self.images = images;
        self
    }
}

/// Comment on joint un fournisseur : clé API (facturation à l'usage) ou abonnement
/// via la CLI officielle installée sur le PC (Claude Code / Antigravity CLI).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    #[default]
    Api,
    Cli,
}

/// Modèle proposé dans le sélecteur (liste renvoyée par l'API du fournisseur).
#[derive(Debug, Clone, Serialize)]
pub struct ModelInfo {
    pub id: String,
    pub display_name: String,
}

/// Métadonnées `usage` exactes renvoyées par les API.
/// `input` = tokens d'entrée facturés plein tarif (hors cache).
#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct Usage {
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
}

pub struct StreamRequest<'a> {
    pub api_key: &'a str,
    pub model: &'a str,
    pub system: Option<&'a str>,
    pub messages: &'a [ChatMsg],
    pub max_tokens: u32,
    /// Anthropic : poser des points de cache (`cache_control`) sur le système et l'historique.
    pub prompt_cache: bool,
    /// Gemini : nom d'un `cachedContents/...` contenant déjà le système et le début de l'historique.
    pub cached_content: Option<&'a str>,
}

/// Exécute un futur en vérifiant régulièrement le drapeau d'annulation,
/// pour que le bouton « Stop » réagisse même pendant l'attente du premier token.
pub async fn cancellable<F: Future>(fut: F, cancel: &AtomicBool) -> AppResult<F::Output> {
    tokio::pin!(fut);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        if let Ok(v) = tokio::time::timeout(Duration::from_millis(200), &mut fut).await {
            return Ok(v);
        }
    }
}

/// Transforme une réponse HTTP non-2xx en message d'erreur lisible
/// (les deux API renvoient `{"error": {"message": ...}}`).
pub async fn check_status(resp: reqwest::Response, provider: &str) -> AppResult<reqwest::Response> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = resp.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
        .unwrap_or(body);
    let hint = match status.as_u16() {
        401 | 403 => " (clé API invalide ?)",
        404 => " (nom de modèle introuvable ?)",
        429 => " (quota ou limite de débit atteint)",
        529 | 503 => " (service surchargé, réessaie)",
        _ => "",
    };
    Err(AppError::Api(format!(
        "{provider} — HTTP {}{hint} : {}",
        status.as_u16(),
        truncate(&msg, 500)
    )))
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(max).collect::<String>())
    }
}
