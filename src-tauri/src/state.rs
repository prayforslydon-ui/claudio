use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

pub struct GeminiCache {
    pub name: String,
    pub expires: Instant,
}

/// Ce dont un appel de modèle a besoin : client HTTP (mode API) et bac à sable des CLI (mode abonnement).
#[derive(Clone)]
pub struct Ctx {
    pub http: reqwest::Client,
    pub sandbox: PathBuf,
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub ctx: Ctx,
    /// Dossier de données de l'app (%APPDATA%\com.claudio.desktop).
    pub data_dir: PathBuf,
    /// Drapeaux d'annulation des échanges en cours, indexés par id d'échange.
    pub running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Caches Gemini explicites, indexés par empreinte (modèle + système + préfixe).
    pub gemini_caches: Mutex<HashMap<u64, GeminiCache>>,
    /// Modèles pour lesquels la création de cache a échoué (offre gratuite, minimum non atteint…) :
    /// on n'essaie plus pendant la session.
    pub gemini_cache_disabled: Mutex<HashSet<String>>,
}

impl AppState {
    pub fn new(conn: Connection, data_dir: PathBuf) -> AppResult<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("Claudio/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            // Pas de timeout global : un stream peut légitimement durer plusieurs minutes.
            .build()?;
        let sandbox = data_dir.join("cli-sandbox");
        let _ = std::fs::create_dir_all(&sandbox);
        Ok(Self {
            db: Mutex::new(conn),
            ctx: Ctx { http, sandbox },
            data_dir,
            running: Mutex::new(HashMap::new()),
            gemini_caches: Mutex::new(HashMap::new()),
            gemini_cache_disabled: Mutex::new(HashSet::new()),
        })
    }

    pub fn db(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| AppError::other("verrou de la base de données empoisonné"))
    }

    pub fn register(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.running.lock() {
            map.insert(job_id.to_string(), flag.clone());
        }
        flag
    }

    pub fn unregister(&self, job_id: &str) {
        if let Ok(mut map) = self.running.lock() {
            map.remove(job_id);
        }
    }

    pub fn pdf_dir(&self) -> PathBuf {
        self.data_dir.join("pdfs")
    }

    pub fn is_running(&self, job_id: &str) -> bool {
        self.running.lock().map(|m| m.contains_key(job_id)).unwrap_or(false)
    }

    pub fn cancel(&self, job_id: &str) {
        if let Ok(map) = self.running.lock() {
            if let Some(flag) = map.get(job_id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}
