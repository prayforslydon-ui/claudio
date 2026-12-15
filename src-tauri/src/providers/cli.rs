//! Mode « abonnement » : au lieu d'une clé API, Claudio pilote les CLI officielles installées
//! sur le PC, connectées au compte de l'utilisateur :
//! - **Claude Code** (`claude -p`) → abonnement Claude Pro / Max ;
//! - **Antigravity CLI** (`agy -p`) → compte Google (gratuit, AI Pro, Ultra). Elle remplace Gemini CLI
//!   depuis le 18 juin 2026.
//!
//! Les deux CLI sont des agents capables d'agir sur le disque : on les lance dans un dossier bac à sable
//! vide, outils désactivés (Claude Code) ou proscrits par consigne (agy), sans session persistée.
//! Le prompt passe par stdin (jamais en argument : pas de souci d'échappement ni de longueur).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use super::{cancellable, ChatMsg, Role, StreamRequest, Usage};
use crate::error::{AppError, AppResult};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    ClaudeCode,
    Antigravity,
}

impl Tool {
    pub fn label(&self) -> &'static str {
        match self {
            Tool::ClaudeCode => "Claude Code",
            Tool::Antigravity => "Antigravity CLI",
        }
    }
    fn bin_names(&self) -> &'static [&'static str] {
        match self {
            Tool::ClaudeCode => &["claude"],
            Tool::Antigravity => &["agy"],
        }
    }
    fn known_locations(&self) -> Vec<PathBuf> {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let roaming = std::env::var_os("APPDATA").map(PathBuf::from);
        let mut v = Vec::new();
        match self {
            Tool::ClaudeCode => {
                if let Some(h) = &home {
                    v.push(h.join(".local").join("bin").join(exe("claude")));
                    v.push(h.join(".claude").join("local").join(exe("claude")));
                }
                if let Some(r) = &roaming {
                    v.push(r.join("npm").join("claude.cmd"));
                }
            }
            Tool::Antigravity => {
                if let Some(l) = &local {
                    v.push(l.join("agy").join("bin").join("agy.exe"));
                }
                if let Some(h) = &home {
                    v.push(h.join(".local").join("bin").join(exe("agy")));
                }
            }
        }
        v
    }
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Trouve l'exécutable : chemin personnalisé, emplacements d'installation connus, puis PATH.
pub fn resolve(tool: Tool, custom: &str) -> Option<PathBuf> {
    let custom = custom.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        return p.is_file().then_some(p);
    }
    if let Some(p) = tool.known_locations().into_iter().find(|p| p.is_file()) {
        return Some(p);
    }
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for name in tool.bin_names() {
            for ext in exts {
                let candidate = dir.join(format!("{name}{ext}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn base_command(exe: &Path, cwd: &Path) -> Command {
    let mut c = Command::new(exe);
    c.current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

fn not_found(tool: Tool) -> AppError {
    let hint = match tool {
        Tool::ClaudeCode => "installe-le (PowerShell : irm https://claude.ai/install.ps1 | iex), lance « claude » une fois pour te connecter avec ton abonnement",
        Tool::Antigravity => "installe-le (PowerShell : irm https://antigravity.google/cli/install.ps1 | iex), lance « agy » une fois pour te connecter avec ton compte Google",
    };
    AppError::Other(format!("{} introuvable : {hint}, ou renseigne son chemin dans Paramètres → Connexion.", tool.label()))
}

/// Les CLI sont sans état : l'historique est aplati dans un seul message.
pub fn flatten(messages: &[ChatMsg]) -> String {
    match messages {
        [] => String::new(),
        [only] => only.content.clone(),
        [history @ .., last] => {
            let mut s = String::from("<historique_conversation>\n");
            for m in history {
                let who = if m.role == Role::User { "Utilisateur" } else { "Assistant" };
                s.push_str(&format!("[{who}]\n{}\n\n", m.content.trim()));
            }
            s.push_str("</historique_conversation>\n\nNouveau message de l'utilisateur (réponds à celui-ci) :\n");
            s.push_str(&last.content);
            s
        }
    }
}

fn temp_name(prefix: &str, ext: &str) -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    format!("{prefix}-{t}-{}.{ext}", N.fetch_add(1, Ordering::Relaxed))
}

async fn read_stderr(child: &mut tokio::process::Child) -> String {
    let mut buf = String::new();
    if let Some(mut err) = child.stderr.take() {
        let _ = tokio::time::timeout(Duration::from_secs(2), err.read_to_string(&mut buf)).await;
    }
    buf.trim().chars().take(600).collect()
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

pub async fn claude_stream<F: FnMut(&str)>(
    exe_path: &Path,
    sandbox: &Path,
    req: &StreamRequest<'_>,
    cancel: &AtomicBool,
    out: &mut String,
    mut on_delta: F,
) -> AppResult<Usage> {
    std::fs::create_dir_all(sandbox).map_err(|e| AppError::other(format!("bac à sable : {e}")))?;
    let sys_file = sandbox.join(temp_name("system", "md"));
    let system = req.system.filter(|s| !s.trim().is_empty()).unwrap_or("Tu es un assistant utile et précis.");
    std::fs::write(&sys_file, system).map_err(|e| AppError::other(format!("prompt système : {e}")))?;
    let _cleanup = Cleanup(sys_file.clone());

    let mut cmd = base_command(exe_path, sandbox);
    cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
        .args(["--tools", ""])
        .args(["--permission-mode", "dontAsk", "--max-turns", "1", "--no-session-persistence", "--strict-mcp-config"])
        .arg("--system-prompt-file")
        .arg(&sys_file);
    if !req.model.trim().is_empty() {
        cmd.args(["--model", req.model.trim()]);
    }
    let mut child = cmd.spawn().map_err(|e| AppError::other(format!("Impossible de lancer Claude Code : {e}")))?;

    // Message utilisateur unique (images incluses) au format stream-json, puis fermeture de stdin.
    let last_images = req.messages.last().map(|m| m.images.clone()).unwrap_or_default();
    let mut content: Vec<Value> = last_images
        .iter()
        .map(|img| json!({ "type": "image", "source": { "type": "base64", "media_type": img.media_type, "data": img.data } }))
        .collect();
    content.push(json!({ "type": "text", "text": flatten(req.messages) }));
    let line = json!({ "type": "user", "message": { "role": "user", "content": content } }).to_string() + "\n";
    {
        let mut stdin = child.stdin.take().ok_or_else(|| AppError::other("stdin indisponible"))?;
        stdin.write_all(line.as_bytes()).await.map_err(|e| AppError::other(format!("écriture stdin : {e}")))?;
        stdin.flush().await.ok();
    }

    let stdout = child.stdout.take().ok_or_else(|| AppError::other("stdout indisponible"))?;
    let mut lines = BufReader::new(stdout).lines();
    let mut usage = Usage::default();
    let mut got_delta = false;
    let mut finished = false;

    while let Some(line) = cancellable(lines.next_line(), cancel).await?.map_err(|e| AppError::other(format!("lecture : {e}")))? {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        match v["type"].as_str().unwrap_or_default() {
            "stream_event" => {
                let ev = &v["event"];
                if ev["type"] == "content_block_delta" && ev["delta"]["type"] == "text_delta" {
                    if let Some(t) = ev["delta"]["text"].as_str() {
                        got_delta = true;
                        out.push_str(t);
                        on_delta(t);
                    }
                }
            }
            // Repli si la version installée n'émet pas les messages partiels.
            "assistant" if !got_delta => {
                if let Some(blocks) = v["message"]["content"].as_array() {
                    for b in blocks.iter().filter(|b| b["type"] == "text") {
                        if let Some(t) = b["text"].as_str() {
                            out.push_str(t);
                            on_delta(t);
                        }
                    }
                }
            }
            "result" => {
                finished = true;
                let u = &v["usage"];
                usage.input = u["input_tokens"].as_u64().unwrap_or(0);
                usage.cache_read = u["cache_read_input_tokens"].as_u64().unwrap_or(0);
                usage.cache_write = u["cache_creation_input_tokens"].as_u64().unwrap_or(0);
                usage.output = u["output_tokens"].as_u64().unwrap_or(0);
                if v["is_error"].as_bool() == Some(true) {
                    let msg = v["result"].as_str().or(v["subtype"].as_str()).unwrap_or("erreur inconnue");
                    return Err(AppError::Api(format!("Claude Code : {msg}")));
                }
                if out.trim().is_empty() {
                    if let Some(t) = v["result"].as_str() {
                        out.push_str(t);
                        on_delta(t);
                    }
                }
                break;
            }
            _ => {}
        }
    }

    if !finished {
        let status = child.wait().await.ok();
        let err = read_stderr(&mut child).await;
        if out.trim().is_empty() {
            return Err(AppError::Api(format!(
                "Claude Code s'est arrêté sans réponse{}{}",
                status.and_then(|s| s.code()).map(|c| format!(" (code {c})")).unwrap_or_default(),
                if err.is_empty() { String::new() } else { format!(" : {err}") }
            )));
        }
    }
    Ok(usage)
}

// ---------------------------------------------------------------------------
// Antigravity CLI (Gemini via compte Google)
// ---------------------------------------------------------------------------

/// Deux façons de passer le prompt à `agy`, selon la version installée :
/// - `Stdin` : `--input-format stream-json`, prompt en JSON sur l'entrée standard (aucune limite de taille) ;
/// - `Arg`   : `-p=<prompt>` (forme exigée par les versions où `-p` prend une valeur ; ~30 000 caractères max sous Windows).
#[derive(Clone, Copy, PartialEq, Eq)]
enum AgyMode {
    Stdin,
    Arg,
}

/// Erreur d'usage de la CLI (option refusée) : on peut réessayer avec l'autre mode.
const USAGE_ERROR: &str = "__AGY_USAGE__";

pub async fn agy_stream<F: FnMut(&str)>(
    exe_path: &Path,
    sandbox: &Path,
    req: &StreamRequest<'_>,
    cancel: &AtomicBool,
    out: &mut String,
    mut on_delta: F,
) -> AppResult<Usage> {
    std::fs::create_dir_all(sandbox).map_err(|e| AppError::other(format!("bac à sable : {e}")))?;

    // agy n'a pas d'option de prompt système et n'accepte que du texte en entrée.
    let has_images = req.messages.last().is_some_and(|m| !m.images.is_empty());
    let mut prompt = String::new();
    if let Some(sys) = req.system.filter(|s| !s.trim().is_empty()) {
        prompt.push_str(&format!("<consignes>\n{sys}\n</consignes>\n\n"));
    }
    prompt.push_str(&flatten(req.messages));
    prompt.push_str("\n\n(Réponds directement en texte. N'utilise aucun outil, ne lis ni n'écris aucun fichier.)");
    if has_images {
        let note = "> ℹ️ L'image jointe n'a pas pu être transmise à Gemini en mode abonnement (Antigravity CLI n'accepte que du texte). Réponse basée sur le texte seul.\n\n";
        out.push_str(note);
        on_delta(note);
    }

    // agy attend un identifiant complet avec niveau (« gemini-4-hydrogen-medium ») et échoue sur un nom
    // inconnu : on traduit le choix de Claudio vers un identifiant réellement proposé par `agy models`.
    let model = resolve_agy_model(exe_path, req.model).await;
    let model = model.as_deref().unwrap_or("");

    match agy_once(exe_path, sandbox, model, &prompt, AgyMode::Stdin, cancel, out, &mut on_delta).await {
        Err(AppError::Other(m)) if m == USAGE_ERROR => {
            agy_once(exe_path, sandbox, model, &prompt, AgyMode::Arg, cancel, out, &mut on_delta)
                .await
                .map_err(|e| match e {
                    AppError::Other(m) if m == USAGE_ERROR => {
                        AppError::Api("Antigravity CLI a refusé les options de Claudio : mets-le à jour (agy update) puis réessaie.".into())
                    }
                    other => other,
                })
        }
        other => other,
    }
}

#[allow(clippy::too_many_arguments)]
async fn agy_once<F: FnMut(&str)>(
    exe_path: &Path,
    sandbox: &Path,
    model: &str,
    prompt: &str,
    mode: AgyMode,
    cancel: &AtomicBool,
    out: &mut String,
    on_delta: &mut F,
) -> AppResult<Usage> {
    let mut cmd = base_command(exe_path, sandbox);
    match mode {
        AgyMode::Stdin => {
            cmd.args(["--input-format", "stream-json"]);
        }
        AgyMode::Arg => {
            // Limite de la ligne de commande Windows (~32 767 car.) : on garde la fin, la plus récente.
            const MAX: usize = 28_000;
            let total = prompt.chars().count();
            let p: String = if total > MAX {
                let tail: String = prompt.chars().skip(total - MAX).collect();
                format!("[Début de l'historique tronqué]\n{tail}")
            } else {
                prompt.to_string()
            };
            cmd.arg(format!("-p={p}"));
        }
    }
    cmd.args(["--output-format", "stream-json", "--print-timeout", "15m"]);
    if !model.trim().is_empty() {
        cmd.arg(format!("--model={}", model.trim()));
    }
    let mut child = cmd.spawn().map_err(|e| AppError::other(format!("Impossible de lancer Antigravity CLI : {e}")))?;

    {
        let mut stdin = child.stdin.take().ok_or_else(|| AppError::other("stdin indisponible"))?;
        if mode == AgyMode::Stdin {
            let line = json!({ "event": "user", "message": { "content": prompt } }).to_string() + "\n";
            stdin.write_all(line.as_bytes()).await.map_err(|e| AppError::other(format!("écriture stdin : {e}")))?;
            stdin.flush().await.ok();
        }
        // stdin fermé ici : agy termine la session après ce tour.
    }

    let stdout = child.stdout.take().ok_or_else(|| AppError::other("stdout indisponible"))?;
    let mut lines = BufReader::new(stdout).lines();
    let mut usage = Usage::default();
    let mut step_text: std::collections::HashMap<i64, String> = Default::default();
    let mut finished = false;
    let prefix_len = out.len();

    while let Some(line) = cancellable(lines.next_line(), cancel).await?.map_err(|e| AppError::other(format!("lecture : {e}")))? {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        match v["event"].as_str().unwrap_or_default() {
            "step_update" => {
                let s = &v["step_update"];
                if s["step_type"] != "agent_response" {
                    continue;
                }
                let Some(delta) = s["text_delta"].as_str() else { continue };
                let acc = step_text.entry(s["step_index"].as_i64().unwrap_or(0)).or_default();
                // L'événement DONE peut répéter le texte complet de l'étape : on ne le double pas.
                if s["state"] == "DONE" && !acc.is_empty() && delta == acc.as_str() {
                    continue;
                }
                acc.push_str(delta);
                out.push_str(delta);
                on_delta(delta);
            }
            "result" => {
                finished = true;
                let r = &v["result"];
                let u = &r["usage"];
                usage.cache_read = u["cache_read_tokens"].as_u64().unwrap_or(0);
                usage.input = u["input_tokens"].as_u64().unwrap_or(0).saturating_sub(usage.cache_read);
                usage.output = u["output_tokens"].as_u64().unwrap_or(0) + u["thinking_tokens"].as_u64().unwrap_or(0);
                let status = r["status"].as_str().unwrap_or("SUCCESS");
                if status != "SUCCESS" {
                    // `error` est une chaîne d'après la doc ; on accepte aussi un objet par sécurité.
                    let mut msg = r["error"]
                        .as_str()
                        .or_else(|| r["error"]["message"].as_str())
                        .map(str::to_string)
                        .unwrap_or_default();
                    if msg.trim().is_empty() {
                        msg = read_stderr(&mut child).await;
                    }
                    if msg.trim().is_empty() {
                        msg = format!("statut {status} sans détail (journal : %USERPROFILE%\\.gemini\\antigravity-cli\\cli.log)");
                    }
                    let hint = if msg.to_lowercase().contains("model") {
                        format!(" — modèle demandé : « {} ». Choisis-en un dans Paramètres → Connexion.", if model.is_empty() { "par défaut" } else { model })
                    } else {
                        String::new()
                    };
                    return Err(AppError::Api(format!("Antigravity CLI ({status}) : {msg}{hint}")));
                }
                if out.len() == prefix_len {
                    if let Some(t) = r["response"].as_str() {
                        out.push_str(t);
                        on_delta(t);
                    }
                }
                break;
            }
            _ => {}
        }
    }

    if !finished {
        let status = child.wait().await.ok();
        let code = status.and_then(|s| s.code());
        let err = read_stderr(&mut child).await;
        if out.len() == prefix_len {
            // Code 2 = option refusée (usage) : l'appelant réessaie avec l'autre mode.
            if code == Some(2) && !err.to_lowercase().contains("auth") && !err.to_lowercase().contains("login") {
                return Err(AppError::Other(USAGE_ERROR.into()));
            }
            return Err(AppError::Api(format!(
                "Antigravity CLI s'est arrêté sans réponse{}{}",
                code.map(|c| format!(" (code {c})")).unwrap_or_default(),
                if err.is_empty() { String::new() } else { format!(" : {err}") }
            )));
        }
    }
    Ok(usage)
}

// ---------------------------------------------------------------------------
// Diagnostic, modèles, connexion
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct CliInfo {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

pub async fn info(tool: Tool, custom: &str) -> CliInfo {
    let Some(path) = resolve(tool, custom) else {
        return CliInfo { found: false, path: None, version: None };
    };
    let mut cmd = Command::new(&path);
    cmd.arg("--version").stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let version = match tokio::time::timeout(Duration::from_secs(15), cmd.output()).await {
        Ok(Ok(o)) => Some(String::from_utf8_lossy(&o.stdout).trim().lines().next().unwrap_or_default().to_string()),
        _ => None,
    };
    CliInfo { found: true, path: Some(path.display().to_string()), version }
}

/// `agy models` : liste les identifiants de modèles disponibles pour le compte connecté.
pub async fn agy_models(custom: &str) -> Vec<String> {
    let Some(path) = resolve(Tool::Antigravity, custom) else { return Vec::new() };
    agy_models_at(&path).await
}

/// Liste des identifiants de `agy models` (une ligne = « identifiant   Nom affiché »), mise en cache.
async fn agy_models_at(path: &Path) -> Vec<String> {
    static CACHE: std::sync::Mutex<Option<Vec<String>>> = std::sync::Mutex::new(None);
    if let Some(list) = CACHE.lock().ok().and_then(|c| c.clone()) {
        return list;
    }
    let mut cmd = Command::new(path);
    cmd.arg("models").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let Ok(Ok(o)) = tokio::time::timeout(Duration::from_secs(20), cmd.output()).await else { return Vec::new() };
    let text = String::from_utf8_lossy(&o.stdout);
    let mut models: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(first) = line.split_whitespace().next() else { continue };
        let id = first.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '.' && c != '_');
        let valid = id.len() > 3
            && id.contains('-')
            && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.' | '_'));
        if valid && !models.iter().any(|m| m == id) {
            models.push(id.to_string());
        }
    }
    if !models.is_empty() {
        if let Ok(mut c) = CACHE.lock() {
            *c = Some(models.clone());
        }
    }
    models
}

/// Traduit le modèle choisi dans Claudio en identifiant `agy` valide.
/// - vide → modèle par défaut de agy ;
/// - identifiant exact → tel quel ;
/// - nom sans niveau (« gemini-4-hydrogen ») → variante « -medium », sinon « -high », sinon la première ;
/// - nom inconnu → modèle par défaut de agy (plutôt qu'un échec).
async fn resolve_agy_model(path: &Path, requested: &str) -> Option<String> {
    let req = requested.trim().to_lowercase();
    if req.is_empty() {
        return None;
    }
    let list = agy_models_at(path).await;
    if list.is_empty() {
        // Liste indisponible : on transmet tel quel.
        return Some(req);
    }
    pick_agy_model(&list, &req).map(str::to_string)
}

fn pick_agy_model<'a>(list: &'a [String], req: &str) -> Option<&'a str> {
    if let Some(m) = list.iter().find(|m| m.as_str() == req) {
        return Some(m);
    }
    let prefix = format!("{req}-");
    let variants: Vec<&String> = list.iter().filter(|m| m.starts_with(&prefix)).collect();
    for tier in ["medium", "high", "low"] {
        if let Some(m) = variants.iter().find(|m| m.ends_with(&format!("-{tier}"))) {
            return Some(m.as_str());
        }
    }
    variants.first().map(|m| m.as_str())
}

/// Ouvre une console avec la CLI en mode interactif, pour que l'utilisateur se connecte une fois.
pub fn open_login(tool: Tool, custom: &str) -> AppResult<()> {
    let path = resolve(tool, custom).ok_or_else(|| not_found(tool))?;
    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", tool.label()])
            .arg(&path)
            .spawn()
            .map_err(|e| AppError::other(format!("ouverture de la console : {e}")))?;
    }
    #[cfg(not(windows))]
    {
        // Linux : on tente les terminaux usuels (XFCE, GNOME, KDE, xterm).
        let term = ["xfce4-terminal", "gnome-terminal", "konsole", "xterm"]
            .iter()
            .find(|t| std::process::Command::new("which").arg(t).output().map(|o| o.status.success()).unwrap_or(false))
            .ok_or_else(|| AppError::other("aucun terminal trouvé : lance la CLI manuellement"))?;
        let arg = if *term == "gnome-terminal" { "--" } else { "-e" };
        std::process::Command::new(term)
            .arg(arg)
            .arg(&path)
            .spawn()
            .map_err(|e| AppError::other(format!("ouverture du terminal : {e}")))?;
    }
    Ok(())
}

/// Installe la CLI officielle (binaire natif, sans Node.js) via le script de l'éditeur.
/// Utilisé par l'assistant de premier lancement si l'installateur n'a pas pu le faire.
pub async fn install(tool: Tool) -> AppResult<String> {
    let (ps, sh) = match tool {
        Tool::ClaudeCode => ("irm https://claude.ai/install.ps1 | iex", "curl -fsSL https://claude.ai/install.sh | bash"),
        Tool::Antigravity => (
            "irm https://antigravity.google/cli/install.ps1 | iex",
            "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        ),
    };
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps]);
        c
    } else {
        let mut c = Command::new("bash");
        c.args(["-c", sh]);
        c
    };
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(Duration::from_secs(600), cmd.output())
        .await
        .map_err(|_| AppError::other(format!("Installation de {} trop longue (10 min).", tool.label())))?
        .map_err(|e| AppError::other(format!("Lancement de l'installation : {e}")))?;
    let log = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let tail: String = log.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    if resolve(tool, "").is_some() {
        Ok(format!("{} installé.", tool.label()))
    } else {
        Err(AppError::other(format!("{} n'a pas pu être installé : {tail}", tool.label())))
    }
}

pub fn ensure_found(tool: Tool, custom: &str) -> AppResult<PathBuf> {
    resolve(tool, custom).ok_or_else(|| not_found(tool))
}

/// Supprime le fichier temporaire à la fin de l'appel, même en cas d'erreur.
struct Cleanup(PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(test)]
mod agy_model_tests {
    use super::pick_agy_model;

    #[test]
    fn picks_tier_variant() {
        let l: Vec<String> = ["gemini-4-neon-xhigh", "gemini-4-hydrogen-high", "gemini-4-hydrogen-medium", "gemini-pro-orchestrator"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(pick_agy_model(&l, "gemini-4-hydrogen"), Some("gemini-4-hydrogen-medium"));
        assert_eq!(pick_agy_model(&l, "gemini-4-neon"), Some("gemini-4-neon-xhigh"));
        assert_eq!(pick_agy_model(&l, "gemini-4-hydrogen-high"), Some("gemini-4-hydrogen-high"));
        assert_eq!(pick_agy_model(&l, "gemini-9"), None);
    }
}
