//! Stockage des clés API dans le Gestionnaire d'identifiants Windows
//! (Keychain sur macOS, Secret Service sur Linux) via `keyring`.
//! Les clés ne transitent jamais vers le frontend : il ne reçoit que des booléens.

use crate::error::AppResult;
use crate::providers::Provider;

const SERVICE: &str = "Claudio";

fn entry(p: Provider) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, p.key_account())
}

pub fn get(p: Provider) -> AppResult<Option<String>> {
    match entry(p)?.get_password() {
        Ok(k) if !k.trim().is_empty() => Ok(Some(k)),
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn set(p: Provider, key: &str) -> AppResult<()> {
    entry(p)?.set_password(key.trim())?;
    Ok(())
}

pub fn delete(p: Provider) -> AppResult<()> {
    match entry(p)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// Renvoie la clé, ou un message d'erreur prêt à afficher dans le panneau du fournisseur.
pub fn lookup(p: Provider) -> Result<String, String> {
    match get(p) {
        Ok(Some(k)) => Ok(k),
        Ok(None) => Err(format!(
            "Clé API {} manquante — ajoute-la dans les Paramètres.",
            p.label()
        )),
        Err(e) => Err(e.to_string()),
    }
}
