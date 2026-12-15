//! ClaudioSetup.exe — installateur graphique de Claudio.
//!
//! Un seul exécutable portable qui :
//! 1. déploie Claudio (l'installeur NSIS est embarqué dans ce binaire et lancé en mode silencieux) ;
//! 2. installe Claude Code et Antigravity CLI depuis leurs sources officielles (binaires natifs) ;
//! 3. crée le raccourci Bureau et lance Claudio.
//! Tout est en mode utilisateur : aucun droit administrateur requis.

use std::path::PathBuf;
use std::process::Stdio;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

/// Installeur NSIS de Claudio, copié ici par build-installer.ps1 avant la compilation.
static PAYLOAD: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/payload/claudio-app-setup.exe"
));

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn env_path(var: &str) -> PathBuf {
    std::env::var_os(var).map(PathBuf::from).unwrap_or_default()
}

fn claude_path() -> PathBuf {
    env_path("USERPROFILE")
        .join(".local")
        .join("bin")
        .join("claude.exe")
}

fn agy_path() -> PathBuf {
    env_path("LOCALAPPDATA")
        .join("agy")
        .join("bin")
        .join("agy.exe")
}

fn find_claudio() -> Option<PathBuf> {
    [
        env_path("LOCALAPPDATA").join("Claudio").join("Claudio.exe"),
        env_path("LOCALAPPDATA")
            .join("Programs")
            .join("Claudio")
            .join("Claudio.exe"),
        env_path("ProgramFiles").join("Claudio").join("Claudio.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

fn on_path(name: &str) -> bool {
    std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|d| d.join(format!("{name}.exe")).is_file()))
        .unwrap_or(false)
}

#[derive(Serialize)]
struct Status {
    claudio: bool,
    claude: bool,
    agy: bool,
    payload_mb: f64,
    install_dir: String,
}

#[tauri::command]
fn check_status() -> Status {
    Status {
        claudio: find_claudio().is_some(),
        claude: claude_path().is_file() || on_path("claude"),
        agy: agy_path().is_file() || on_path("agy"),
        payload_mb: PAYLOAD.len() as f64 / 1_048_576.0,
        install_dir: env_path("LOCALAPPDATA")
            .join("Claudio")
            .display()
            .to_string(),
    }
}

#[derive(Serialize, Clone)]
struct LogLine<'a> {
    step: &'a str,
    line: &'a str,
}

/// Retire les séquences ANSI (couleurs, barres de progression) des sorties PowerShell.
fn clean(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
            continue;
        }
        if c != '\r' {
            out.push(c);
        }
    }
    out.trim().to_string()
}

/// Lance une commande sans fenêtre et relaie chaque ligne de sortie à l'interface (événement `setup:log`).
async fn run_logged(app: &AppHandle, step: &str, mut cmd: Command) -> Result<(), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("lancement impossible : {e}"))?;

    let stderr = child.stderr.take();
    let (app2, step2) = (app.clone(), step.to_string());
    let errors = tauri::async_runtime::spawn(async move {
        let mut last = String::new();
        if let Some(err) = stderr {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let l = clean(&l);
                if !l.is_empty() {
                    let _ = app2.emit(
                        "setup:log",
                        LogLine {
                            step: &step2,
                            line: &l,
                        },
                    );
                    last = l;
                }
            }
        }
        last
    });

    if let Some(out) = child.stdout.take() {
        let mut lines = BufReader::new(out).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            let l = clean(&l);
            if !l.is_empty() {
                let _ = app.emit("setup:log", LogLine { step, line: &l });
            }
        }
    }
    let last_err = errors.await.unwrap_or_default();
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "échec (code {}){}",
            status.code().unwrap_or(-1),
            if last_err.is_empty() {
                String::new()
            } else {
                format!(" : {last_err}")
            }
        ))
    }
}

fn powershell(script: &str) -> Command {
    let mut c = Command::new("powershell.exe");
    c.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
    ]);
    c
}

/// Une étape d'installation : `claudio`, `claude` ou `agy`.
#[tauri::command]
async fn install_step(app: AppHandle, step: String) -> Result<String, String> {
    let say = |line: &str| {
        let _ = app.emit("setup:log", LogLine { step: &step, line });
    };
    match step.as_str() {
        "claudio" => {
            say("Décompression de Claudio…");
            let tmp = std::env::temp_dir().join("claudio-app-setup.exe");
            tokio::fs::write(&tmp, PAYLOAD)
                .await
                .map_err(|e| format!("écriture temporaire : {e}"))?;
            say("Installation dans ton profil (sans droits administrateur)…");
            let mut cmd = Command::new(&tmp);
            // /S : installation silencieuse NSIS. Les CLI sont gérées par les étapes suivantes.
            cmd.arg("/S").env("CLAUDIO_SKIP_CLI", "1");
            let res = run_logged(&app, &step, cmd).await;
            let _ = tokio::fs::remove_file(&tmp).await;
            res?;
            let path = find_claudio().ok_or("Claudio n'a pas été trouvé après l'installation.")?;
            say("Claudio est installé.");
            Ok(path.display().to_string())
        }
        "claude" => {
            if claude_path().is_file() || on_path("claude") {
                say("Claude Code est déjà installé.");
                return Ok("déjà installé".into());
            }
            say("Téléchargement de Claude Code (binaire officiel Anthropic)…");
            run_logged(
                &app,
                &step,
                powershell("irm https://claude.ai/install.ps1 | iex"),
            )
            .await?;
            if claude_path().is_file() {
                say("Claude Code est prêt.");
                Ok("installé".into())
            } else {
                Err("Claude Code n'a pas été trouvé après l'installation.".into())
            }
        }
        "agy" => {
            if agy_path().is_file() || on_path("agy") {
                say("Antigravity CLI est déjà installé.");
                return Ok("déjà installé".into());
            }
            say("Téléchargement d'Antigravity CLI (binaire officiel Google)…");
            run_logged(
                &app,
                &step,
                powershell("irm https://antigravity.google/cli/install.ps1 | iex"),
            )
            .await?;
            if agy_path().is_file() {
                say("Antigravity CLI est prêt.");
                Ok("installé".into())
            } else {
                Err("Antigravity CLI n'a pas été trouvé après l'installation.".into())
            }
        }
        other => Err(format!("étape inconnue : {other}")),
    }
}

/// Raccourci Bureau (créé ou retiré) puis lancement éventuel de Claudio.
#[tauri::command]
async fn finish(app: AppHandle, shortcut: bool, launch: bool) -> Result<(), String> {
    let exe = find_claudio().ok_or("Claudio introuvable.")?;
    let target = exe.display().to_string().replace('\'', "''");
    let script = if shortcut {
        format!(
            "$d=[Environment]::GetFolderPath('Desktop'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut(\"$d\\Claudio.lnk\"); \
             $s.TargetPath='{target}'; $s.IconLocation='{target},0'; $s.Description='Claudio — révision médicale double IA'; $s.Save()"
        )
    } else {
        "$d=[Environment]::GetFolderPath('Desktop'); Remove-Item \"$d\\Claudio.lnk\" -ErrorAction SilentlyContinue".to_string()
    };
    run_logged(&app, "desktop", powershell(&script)).await?;
    if launch {
        std::process::Command::new(&exe)
            .spawn()
            .map_err(|e| format!("lancement de Claudio : {e}"))?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![check_status, install_step, finish])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de l'installateur");
}
