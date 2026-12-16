use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::pricing::{default_prices, Price};
use crate::prompts::{DEFAULT_FUSION_PROMPT, MEDICAL_SYSTEM_PROMPT};
use crate::providers::{Backend, Provider};

/// Paramètres persistés dans la table `settings` (une ligne JSON).
/// `#[serde(default)]` permet d'ajouter des champs sans casser les anciennes bases.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Assistant de premier lancement terminé.
    pub onboarded: bool,

    // --- Connexion : clé API ou abonnement via CLI ---
    pub claude_backend: Backend,
    pub gemini_backend: Backend,
    /// Chemin de `claude` (vide = détection automatique).
    pub claude_cli_path: String,
    /// Chemin de `agy` (vide = détection automatique).
    pub gemini_cli_path: String,
    /// Modèle passé à `agy --model` (vide = modèle par défaut du compte).
    pub gemini_cli_model: String,

    // --- Modèles principaux ---
    pub claude_model: String,
    pub gemini_model: String,
    /// Fournisseur qui joue le rôle de Juge/Synthétiseur.
    pub synthesizer: Provider,
    pub fusion_prompt: String,
    /// Prompt système envoyé aux deux IA (tuteur médical par défaut).
    pub system_prompt: String,
    /// Modèle Claude du « Mode Raisonnement Lourd ».
    pub heavy_model: String,
    /// max_tokens envoyé à Claude (obligatoire dans l'API Anthropic).
    pub max_tokens: u32,
    /// "fusion" | "split" | "stack"
    pub view_mode: String,

    // --- Valeurs par défaut des toggles pour une NOUVELLE conversation ---
    pub default_auto_fuse: bool,
    pub default_caveman: bool,
    pub default_ponytail: bool,

    // --- Modèle léger (titres, compaction, fusion simple) ---
    pub utility_provider: Provider,
    pub utility_model: String,
    /// "main" (toujours le modèle principal) | "light" (toujours le léger) | "auto"
    /// (léger quand les deux réponses sont courtes et sans code).
    pub fusion_routing: String,
    pub auto_title: bool,

    // --- Token Saver ---
    pub compress_inputs: bool,
    pub offcontext_enabled: bool,
    pub prompt_cache: bool,
    pub gemini_explicit_cache: bool,
    /// Seuil (tokens estimés) à partir duquel on crée un cache Gemini explicite.
    pub gemini_cache_min_tokens: u32,
    pub auto_compact: bool,
    /// Taille d'historique (tokens estimés) qui déclenche la compaction automatique.
    pub auto_compact_tokens: u32,

    // --- Coûts ---
    pub prices: Vec<Price>,
    /// "USD" | "EUR"
    pub currency: String,
    pub usd_to_eur: f64,

    // --- Téléphone (serveur Wi-Fi local) ---
    /// Le serveur local démarre avec Claudio.
    pub lan_enabled: bool,
    pub lan_port: u16,
    /// Jeton d'appairage (secret partagé avec les téléphones via le QR code).
    pub lan_token: String,

    // --- Planning, Pomodoro, notifications ---
    /// Rappels (séances, examens) et fin de Pomodoro en notification système.
    pub notifications_enabled: bool,
    pub pomodoro_work: u32,
    pub pomodoro_short_break: u32,
    pub pomodoro_long_break: u32,
    /// Nombre de Pomodoros avant une longue pause.
    pub pomodoro_cycles: u32,

    // --- Enregistreur de cours ---
    /// Modèle Whisper : « small » (précis) ou « base » (rapide, repli automatique si le PC ne suit pas).
    pub transcribe_model: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            onboarded: false,
            // Par défaut : les abonnements (Claude Code + Antigravity CLI installés par l'installateur).
            claude_backend: Backend::Cli,
            gemini_backend: Backend::Cli,
            claude_cli_path: String::new(),
            gemini_cli_path: String::new(),
            gemini_cli_model: String::new(),
            claude_model: "claude-sonnet-5-5".into(),
            gemini_model: "gemini-4-hydrogen".into(),
            synthesizer: Provider::Claude,
            fusion_prompt: DEFAULT_FUSION_PROMPT.into(),
            system_prompt: MEDICAL_SYSTEM_PROMPT.into(),
            heavy_model: "claude-opus-5-5".into(),
            max_tokens: 8192,
            view_mode: "fusion".into(),
            default_auto_fuse: true,
            default_caveman: false,
            default_ponytail: false,
            utility_provider: Provider::Claude,
            utility_model: "claude-haiku-5-5".into(),
            fusion_routing: "auto".into(),
            auto_title: true,
            compress_inputs: true,
            offcontext_enabled: true,
            prompt_cache: true,
            gemini_explicit_cache: true,
            gemini_cache_min_tokens: 4096,
            auto_compact: true,
            auto_compact_tokens: 24_000,
            prices: default_prices(),
            currency: "EUR".into(),
            usd_to_eur: 0.86,
            lan_enabled: false,
            lan_port: 47830,
            lan_token: String::new(),
            notifications_enabled: true,
            pomodoro_work: 25,
            pomodoro_short_break: 5,
            pomodoro_long_break: 15,
            pomodoro_cycles: 4,
            transcribe_model: "small".into(),
        }
    }
}

impl Settings {
    pub fn model_for(&self, p: Provider) -> &str {
        match p {
            Provider::Claude => &self.claude_model,
            Provider::Gemini => self.gemini_model_for_backend(),
        }
    }

    pub fn backend(&self, p: Provider) -> Backend {
        match p {
            Provider::Claude => self.claude_backend,
            Provider::Gemini => self.gemini_backend,
        }
    }

    /// En mode abonnement, Gemini passe par `agy`, dont les identifiants de modèles diffèrent de l'API.
    pub fn gemini_model_for_backend(&self) -> &str {
        match self.gemini_backend {
            Backend::Cli => &self.gemini_cli_model,
            Backend::Api => &self.gemini_model,
        }
    }

    pub fn cli_path(&self, p: Provider) -> &str {
        match p {
            Provider::Claude => &self.claude_cli_path,
            Provider::Gemini => &self.gemini_cli_path,
        }
    }

    pub fn sanitized(mut self) -> Self {
        let d = Settings::default();
        let fix = |s: &mut String, def: String| {
            *s = s.trim().to_string();
            if s.is_empty() {
                *s = def;
            }
        };
        fix(&mut self.claude_model, d.claude_model);
        fix(&mut self.gemini_model, d.gemini_model);
        fix(&mut self.utility_model, d.utility_model);
        fix(&mut self.heavy_model, d.heavy_model);
        if self.fusion_prompt.trim().is_empty() {
            self.fusion_prompt = d.fusion_prompt;
        }
        self.max_tokens = self.max_tokens.clamp(256, 128_000);
        self.auto_compact_tokens = self.auto_compact_tokens.clamp(2_000, 1_000_000);
        self.gemini_cache_min_tokens = self.gemini_cache_min_tokens.max(1024);
        if !matches!(self.view_mode.as_str(), "fusion" | "split" | "stack") {
            self.view_mode = d.view_mode;
        }
        if !matches!(self.fusion_routing.as_str(), "main" | "light" | "auto") {
            self.fusion_routing = d.fusion_routing;
        }
        if !matches!(self.currency.as_str(), "USD" | "EUR") {
            self.currency = d.currency;
        }
        if self.prices.is_empty() {
            self.prices = d.prices;
        }
        if !(self.usd_to_eur > 0.0) {
            self.usd_to_eur = d.usd_to_eur;
        }
        if self.lan_port < 1024 {
            self.lan_port = d.lan_port;
        }
        self.pomodoro_work = self.pomodoro_work.clamp(5, 120);
        self.pomodoro_short_break = self.pomodoro_short_break.clamp(1, 60);
        self.pomodoro_long_break = self.pomodoro_long_break.clamp(1, 90);
        self.pomodoro_cycles = self.pomodoro_cycles.clamp(1, 12);
        if self.transcribe_model != "small" && self.transcribe_model != "base" {
            self.transcribe_model = d.transcribe_model.clone();
        }
        self
    }
}

pub fn load(conn: &Connection) -> AppResult<Settings> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| r.get(0))
        .optional()?;
    Ok(raw
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .unwrap_or_default()
        .sanitized())
}

pub fn save(conn: &Connection, s: &Settings) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('app', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![serde_json::to_string(s)?],
    )?;
    Ok(())
}

/// Jeton aléatoire de 48 caractères hexadécimaux (graine du système via `RandomState`).
pub fn random_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::with_capacity(48);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    for i in 0..3u64 {
        let mut h = RandomState::new().build_hasher();
        h.write_u128(nanos);
        h.write_u64(i);
        h.write_u32(std::process::id());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

/// Charge les réglages en s'assurant qu'un jeton d'appairage existe (créé et enregistré au besoin).
pub fn load_with_token(conn: &Connection) -> AppResult<Settings> {
    let mut s = load(conn)?;
    if s.lan_token.len() < 32 {
        s.lan_token = random_token();
        save(conn, &s)?;
    }
    Ok(s)
}
