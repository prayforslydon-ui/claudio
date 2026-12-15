//! Estimation des coûts à partir des métadonnées `usage` renvoyées par les API.
//! Les tarifs changent souvent : ils sont modifiables dans les Paramètres.

use serde::{Deserialize, Serialize};

use crate::providers::Usage;

/// Tarif d'une famille de modèles, en USD par million de tokens.
/// `prefix` est comparé au début de l'id du modèle ; le préfixe le plus long gagne.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Price {
    pub prefix: String,
    pub input: f64,
    pub output: f64,
    /// Multiplicateur appliqué aux tokens lus depuis le cache (ex. 0.1 = −90 %).
    pub cache_read_factor: f64,
    /// Multiplicateur appliqué aux tokens écrits dans le cache (1.25 chez Anthropic, 5 min).
    pub cache_write_factor: f64,
}

fn p(prefix: &str, input: f64, output: f64, read: f64, write: f64) -> Price {
    Price { prefix: prefix.into(), input, output, cache_read_factor: read, cache_write_factor: write }
}

/// Valeurs par défaut (tarifs publics constatés fin 2026 — à vérifier et ajuster dans les Paramètres).
pub fn default_prices() -> Vec<Price> {
    vec![
        p("claude-fable", 10.0, 50.0, 0.025, 1.25),
        p("claude-opus-5-5", 4.0, 20.0, 0.05, 1.25),
        p("claude-sonnet-5-5", 2.0, 10.0, 0.05, 1.25),
        p("claude-haiku-5-5", 0.10, 0.50, 0.1, 1.25),
        p("claude-opus", 5.0, 25.0, 0.1, 1.25),
        p("claude-sonnet", 3.0, 15.0, 0.1, 1.25),
        p("claude-haiku", 1.0, 5.0, 0.1, 1.25),
        p("gemini-4-hydrogen", 1.50, 7.50, 0.1, 1.0),
        p("gemini-4-neon", 3.0, 15.0, 0.1, 1.0),
        p("gemini-4", 3.0, 15.0, 0.1, 1.0), // Carbon / Argon : à renseigner
        p("gemini-3.5-flash-lite", 0.30, 2.50, 0.1, 1.0),
        p("gemini-3.5-flash", 1.50, 7.50, 0.1, 1.0),
        p("gemini-3.1-flash-lite", 0.25, 1.50, 0.1, 1.0),
        p("gemini-3.1-pro", 2.0, 12.0, 0.1, 1.0),
        p("gemini-2.5-flash-lite", 0.10, 0.40, 0.25, 1.0),
        p("gemini-2.5-flash", 0.30, 2.50, 0.1, 1.0),
        p("gemini-2.5-pro", 1.25, 10.0, 0.1, 1.0),
        p("gemini", 1.0, 5.0, 0.1, 1.0),
    ]
}

pub fn find<'a>(prices: &'a [Price], model: &str) -> Option<&'a Price> {
    prices
        .iter()
        .filter(|p| model.starts_with(&p.prefix))
        .max_by_key(|p| p.prefix.len())
}

pub fn cost_usd(p: &Price, u: &Usage) -> f64 {
    (u.input as f64 * p.input
        + u.cache_write as f64 * p.input * p.cache_write_factor
        + u.cache_read as f64 * p.input * p.cache_read_factor
        + u.output as f64 * p.output)
        / 1_000_000.0
}

/// Ce que le cache a fait économiser sur cet appel par rapport à un appel sans cache.
pub fn cache_saving_usd(p: &Price, u: &Usage) -> f64 {
    u.cache_read as f64 * p.input * (1.0 - p.cache_read_factor) / 1_000_000.0
}

pub fn input_cost_usd(p: &Price, tokens: u64) -> f64 {
    tokens as f64 * p.input / 1_000_000.0
}
