use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Base de données : {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Réseau : {0}")]
    Http(#[from] reqwest::Error),
    #[error("JSON : {0}")]
    Json(#[from] serde_json::Error),
    #[error("Gestionnaire d'identifiants : {0}")]
    Keyring(#[from] keyring::Error),
    #[error("{0}")]
    Api(String),
    #[error("Interrompu")]
    Cancelled,
    #[error("{0}")]
    Other(String),
}

impl AppError {
    pub fn other(msg: impl Into<String>) -> Self {
        AppError::Other(msg.into())
    }
}

/// Les erreurs remontent au frontend sous forme de simple chaîne lisible.
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
