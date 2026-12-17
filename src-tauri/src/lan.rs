//! Serveur Wi-Fi local : le PC sert de moteur IA aux téléphones (iPhone, Android) du même réseau.
//!
//! - `GET  /`                  → l'interface de Claudio (fichiers embarqués dans l'exécutable) ;
//! - `POST /api/rpc/{commande}` → mêmes commandes que l'app de bureau, **liste blanche** ;
//! - `GET  /api/ws?t=…`        → événements en direct (streaming des réponses, générations…) ;
//! - `GET  /api/pdf/{id}`      → PDF de la bibliothèque ; `POST /api/import-pdf`, `/api/extract-docx`.
//!
//! Tout `/api` exige le jeton d'appairage (QR code). Les opérations réservées au PC (clés API,
//! chemins de fichiers, installation des CLI) ne sont jamais exposées.

use std::net::{Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, Request, State as AxState};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Listener, Manager};
use tokio::sync::{broadcast, oneshot};

use crate::error::{AppError, AppResult};
use crate::settings::{self, Settings};
use crate::state::AppState;
use crate::{commands as c, exercises as x, highlights as h, library, study as s, transcribe as t};

/// Événements relayés aux téléphones.
const FORWARDED: &[&str] = &[
    "claudio:start",
    "claudio:chunk",
    "claudio:done",
    "claudio:complete",
    "claudio:status",
    "claudio:stats",
    "claudio:chat-updated",
    "claudio:gen",
    "claudio:gen-done",
    "claudio:hl-progress",
    "claudio:transcript",
    "claudio:model-progress",
    "claudio:transcribe-downgrade",
    "claudio:course-progress",
];

/// Message interne : demande aux téléphones connectés de se déconnecter (arrêt, nouveau jeton).
const CLOSE_SENTINEL: &str = "\u{0}close";
const MAX_BODY: usize = 120 * 1024 * 1024;
const HEARTBEAT: &str = "{\"event\":\"claudio:ping\",\"payload\":null}";

pub struct LanServer {
    tx: broadcast::Sender<String>,
    clients: Arc<AtomicUsize>,
    running: Mutex<Option<Running>>,
    last_error: Mutex<Option<String>>,
}

struct Running {
    port: u16,
    stop: oneshot::Sender<()>,
}

impl LanServer {
    fn new() -> Self {
        let (tx, _) = broadcast::channel(4096);
        Self { tx, clients: Arc::new(AtomicUsize::new(0)), running: Mutex::new(None), last_error: Mutex::new(None) }
    }

    fn stop(&self) {
        let running = self.running.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(r) = running {
            let _ = r.stop.send(());
            let _ = self.tx.send(CLOSE_SENTINEL.to_string());
        }
    }

    fn port(&self) -> Option<u16> {
        self.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|r| r.port)
    }
}

#[derive(Clone)]
struct Srv {
    app: AppHandle,
    token: Arc<String>,
    tx: broadcast::Sender<String>,
    clients: Arc<AtomicUsize>,
}

/// À appeler une fois au démarrage : relais des événements, puis démarrage si activé.
pub fn install(app: &AppHandle) {
    let server = LanServer::new();
    for name in FORWARDED {
        let tx = server.tx.clone();
        let event = *name;
        app.listen_any(event, move |e| {
            // Pas d'abonné → rien à faire (aucun téléphone connecté).
            let _ = tx.send(format!("{{\"event\":\"{event}\",\"payload\":{}}}", e.payload()));
        });
    }
    app.manage(server);

    let enabled = app.state::<AppState>().db().ok().and_then(|conn| settings::load(&conn).ok()).map(|s| s.lan_enabled).unwrap_or(false);
    if enabled {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = start(&app).await {
                *app.state::<LanServer>().last_error.lock().unwrap_or_else(|p| p.into_inner()) = Some(e);
            }
        });
    }
}

fn is_usable_lan_ip(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() {
        return false;
    }
    // NordLynx (10.5.0.x), CGNAT/Tailscale (100.64.0.0/10), VirtualBox (192.168.56.x)
    if (a == 10 && b == 5 && c == 0) || (a == 100 && (64..=127).contains(&b)) || (a == 192 && b == 168 && c == 56) {
        return false;
    }
    ip.is_private()
}

fn udp_probe(target: &str) -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect(target).ok()?;
    match sock.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if is_usable_lan_ip(ip) => Some(ip),
        _ => None,
    }
}

#[cfg(windows)]
fn windows_lan_ip() -> Option<Ipv4Addr> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("ipconfig")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut skip_adapter = false;
    let mut best: Option<(u8, Ipv4Addr)> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if !raw.starts_with(' ') && !raw.starts_with('\t') && line.ends_with(':') {
            let low = line.to_lowercase();
            skip_adapter = ["nordlynx", "nordvpn", "openvpn", "wireguard", "tailscale", "zerotier", "virtualbox", "vmware", "hyper-v", "vethernet", "bluetooth", "wsl"]
                .iter()
                .any(|k| low.contains(k));
            continue;
        }
        if skip_adapter {
            continue;
        }
        if line.to_lowercase().contains("ipv4") {
            if let Some(ip_str) = line.rsplit(':').next().map(|s| s.trim().trim_end_matches("(préféré)").trim()) {
                let clean = ip_str.split('(').next().unwrap_or(ip_str).trim();
                if let Ok(ip) = clean.parse::<Ipv4Addr>() {
                    if is_usable_lan_ip(ip) {
                        let [a, b, _, _] = ip.octets();
                        let score = if a == 192 && b == 168 {
                            3
                        } else if a == 172 && (16..=31).contains(&b) {
                            2
                        } else {
                            1
                        };
                        if best.is_none_or(|(bs, _)| score > bs) {
                            best = Some((score, ip));
                        }
                    }
                }
            }
        }
    }
    best.map(|(_, ip)| ip)
}

/// Première adresse IPv4 du PC sur le réseau local (ignore les tunnels VPN comme NordLynx).
pub fn local_ip() -> Option<String> {
    #[cfg(windows)]
    if let Some(ip) = windows_lan_ip() {
        return Some(ip.to_string());
    }
    for target in ["192.168.1.1:80", "192.168.0.1:80", "172.20.10.1:80", "10.0.0.1:80", "8.8.8.8:80"] {
        if let Some(ip) = udp_probe(target) {
            return Some(ip.to_string());
        }
    }
    None
}

async fn start(app: &AppHandle) -> Result<u16, String> {
    let server = app.state::<LanServer>();
    server.stop();
    let s: Settings = {
        let state = app.state::<AppState>();
        let conn = state.db().map_err(|e| e.to_string())?;
        settings::load_with_token(&conn).map_err(|e| e.to_string())?
    };
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, s.lan_port))
        .await
        .map_err(|e| format!("Impossible d'ouvrir le port {} : {e}. Choisis un autre port.", s.lan_port))?;
    let srv = Srv { app: app.clone(), token: Arc::new(s.lan_token.clone()), tx: server.tx.clone(), clients: server.clients.clone() };
    let router = router(srv);
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .await;
    });
    *server.running.lock().unwrap_or_else(|e| e.into_inner()) = Some(Running { port: s.lan_port, stop: stop_tx });
    *server.last_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(s.lan_port)
}

fn router(srv: Srv) -> Router {
    let api = Router::new()
        .route("/ping", get(ping))
        .route("/rpc/{cmd}", post(rpc))
        .route("/pdf/{id}", get(pdf))
        .route("/import-pdf", post(import_pdf))
        .route("/extract-docx", post(extract_docx))
        .route("/ws", get(ws))
        .layer(middleware::from_fn_with_state(srv.clone(), auth));
    Router::new()
        .nest("/api", api)
        .fallback(static_asset)
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn(cors))
        .with_state(srv)
}

// ---------------------------------------------------------------------------
// Middlewares
// ---------------------------------------------------------------------------

/// L'app native du téléphone a sa propre origine : on autorise le CORS, l'accès reste protégé par le jeton.
async fn cors(req: Request, next: Next) -> Response {
    let preflight = req.method() == Method::OPTIONS;
    let mut res = if preflight { StatusCode::NO_CONTENT.into_response() } else { next.run(req).await };
    let h = res.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST, OPTIONS"));
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("authorization, content-type, x-claudio-token, x-file-name, x-folder-id"),
    );
    h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
    h.insert("access-control-allow-private-network", HeaderValue::from_static("true"));
    res
}

fn token_of(headers: &HeaderMap, uri: &Uri) -> Option<String> {
    if let Some(v) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(t) = v.strip_prefix("Bearer ") {
            return Some(t.trim().to_string());
        }
    }
    if let Some(v) = headers.get("x-claudio-token").and_then(|v| v.to_str().ok()) {
        return Some(v.trim().to_string());
    }
    uri.query()?.split('&').find_map(|kv| kv.strip_prefix("t=")).map(str::to_string)
}

/// Comparaison en temps constant (pas d'indice sur la position de la première différence).
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn auth(AxState(srv): AxState<Srv>, req: Request, next: Next) -> Response {
    let ok = token_of(req.headers(), req.uri()).is_some_and(|t| same(&t, &srv.token));
    if !ok {
        return fail(StatusCode::UNAUTHORIZED, "Jeton d'appairage invalide : rescanne le QR code affiché sur le PC.");
    }
    next.run(req).await
}

fn fail(code: StatusCode, msg: impl Into<String>) -> Response {
    (code, Json(json!({ "error": msg.into() }))).into_response()
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

async fn ping() -> Json<Value> {
    Json(json!({ "ok": true, "app": "Claudio", "version": env!("CARGO_PKG_VERSION") }))
}

async fn rpc(AxState(srv): AxState<Srv>, Path(cmd): Path<String>, body: Bytes) -> Response {
    let args: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => return fail(StatusCode::BAD_REQUEST, format!("JSON invalide : {e}")),
        }
    };
    match dispatch(&srv.app, &cmd, args).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, e),
    }
}

async fn pdf(AxState(srv): AxState<Srv>, Path(id): Path<String>) -> Response {
    let path = {
        let state = srv.app.state::<AppState>();
        let conn = match state.db() {
            Ok(c) => c,
            Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        };
        library::pdf_path(&conn, &id)
    };
    match path {
        Ok(p) => match tokio::fs::read(&p).await {
            Ok(bytes) => ([(header::CONTENT_TYPE, "application/pdf")], bytes).into_response(),
            Err(e) => fail(StatusCode::NOT_FOUND, format!("lecture du PDF : {e}")),
        },
        Err(e) => fail(StatusCode::NOT_FOUND, e.to_string()),
    }
}

async fn import_pdf(AxState(srv): AxState<Srv>, headers: HeaderMap, body: Bytes) -> Response {
    let header = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).map(c::percent_decode).filter(|v| !v.is_empty());
    let name = header("x-file-name").unwrap_or_else(|| "document.pdf".into());
    let folder = header("x-folder-id");
    let state = srv.app.state::<AppState>();
    let result = state
        .db()
        .and_then(|conn| library::import_pdf(&conn, &state.pdf_dir(), &crate::orchestrator::new_id("pdf"), &name, &body, folder.as_deref()));
    match result {
        Ok(doc) => Json(doc).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

async fn extract_docx(body: Bytes) -> Response {
    match crate::docx::docx_text(&body) {
        Ok(text) => Json(text).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, e.to_string()),
    }
}

async fn ws(AxState(srv): AxState<Srv>, up: WebSocketUpgrade) -> Response {
    up.on_upgrade(move |socket| client(socket, srv))
}

async fn client(mut socket: WebSocket, srv: Srv) {
    let mut rx = srv.tx.subscribe();
    let n = srv.clients.fetch_add(1, Ordering::SeqCst) + 1;
    let _ = srv.app.emit("claudio:lan-clients", n);
    loop {
        tokio::select! {
            msg = rx.recv() => match msg {
                Ok(text) if text == CLOSE_SENTINEL => break,
                Ok(text) => {
                    if socket.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                // Téléphone trop lent : on saute des fragments (l'événement final contient le texte complet).
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(Message::Ping(p))) => {
                    let _ = socket.send(Message::Pong(p)).await;
                }
                _ => {}
            },
            _ = tokio::time::sleep(Duration::from_secs(20)) => {
                // Battement de cœur lisible par tous les clients (y compris le WebSocket natif du téléphone).
                if socket.send(Message::Text(HEARTBEAT.into())).await.is_err() {
                    break;
                }
            }
        }
    }
    let n = srv.clients.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
    let _ = srv.app.emit("claudio:lan-clients", n);
}

/// Interface de Claudio (mêmes fichiers que l'app de bureau) pour le navigateur du téléphone.
async fn static_asset(AxState(srv): AxState<Srv>, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let resolver = srv.app.asset_resolver();
    let asset = if path.is_empty() {
        resolver.get("index.html".into())
    } else {
        resolver.get(path.to_string()).or_else(|| (!path.contains('.')).then(|| resolver.get("index.html".into())).flatten())
    };
    let Some(asset) = asset else {
        return fail(StatusCode::NOT_FOUND, "introuvable");
    };
    let mut res = Response::new(Body::from(asset.bytes().to_vec()));
    if let Ok(v) = HeaderValue::from_str(asset.mime_type()) {
        res.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    res
}

// ---------------------------------------------------------------------------
// Commandes autorisées depuis le téléphone
// ---------------------------------------------------------------------------

fn arg<T: DeserializeOwned>(args: &Value, key: &str) -> Result<T, String> {
    serde_json::from_value(args.get(key).cloned().unwrap_or(Value::Null)).map_err(|e| format!("argument « {key} » invalide : {e}"))
}

fn out<T: Serialize, E: std::fmt::Display>(r: Result<T, E>) -> Result<Value, String> {
    let v = r.map_err(|e| e.to_string())?;
    serde_json::to_value(v).map_err(|e| e.to_string())
}

async fn dispatch(app: &AppHandle, cmd: &str, a: Value) -> Result<Value, String> {
    let st = || app.state::<AppState>();
    match cmd {
        // --- Réglages (sans jeton ni chemins du PC) ---
        "get_settings" => {
            let mut v = c::get_settings(st()).map_err(|e| e.to_string())?;
            v.lan_token.clear();
            out(Ok::<_, String>(v))
        }
        "save_settings" => {
            let mut incoming: Settings = arg(&a, "settings")?;
            let current = {
                let state = st();
                let conn = state.db().map_err(|e| e.to_string())?;
                settings::load(&conn).map_err(|e| e.to_string())?
            };
            // Les chemins d'exécutables restent ceux du PC : le téléphone ne peut pas les modifier.
            incoming.claude_cli_path = current.claude_cli_path;
            incoming.gemini_cli_path = current.gemini_cli_path;
            let mut v = c::save_settings(st(), incoming).map_err(|e| e.to_string())?;
            v.lan_token.clear();
            out(Ok::<_, String>(v))
        }
        "default_fusion_prompt" => Ok(json!(c::default_fusion_prompt())),
        "key_status" => out(c::key_status().await),
        "list_models" => out(c::list_models(st(), arg(&a, "provider")?).await),
        "cli_status" => out(c::cli_status(st()).await),
        "test_cli" => out(c::test_cli(st(), arg(&a, "provider")?).await),

        // --- Conversations ---
        "list_chats" => out(c::list_chats(st())),
        "get_exchanges" => out(c::get_exchanges(st(), arg(&a, "chatId")?)),
        "rename_chat" => out(c::rename_chat(st(), arg(&a, "chatId")?, arg(&a, "title")?)),
        "delete_chat" => out(c::delete_chat(st(), arg(&a, "chatId")?)),
        "set_chat_flags" => out(c::set_chat_flags(st(), arg(&a, "chatId")?, arg(&a, "flags")?)),
        "get_chat_stats" => out(c::get_chat_stats(st(), arg(&a, "chatId")?)),
        "send_message" => out(
            c::send_message(
                app.clone(),
                st(),
                arg(&a, "chatId")?,
                arg(&a, "exchangeId")?,
                arg(&a, "text")?,
                arg(&a, "attachments")?,
                arg(&a, "images")?,
                arg(&a, "link")?,
                arg(&a, "options")?,
            )
            .await,
        ),
        "get_raw_input" => out(c::get_raw_input(st(), arg(&a, "exchangeId")?)),
        "fuse_exchange" => out(c::fuse_exchange(app.clone(), st(), arg(&a, "exchangeId")?).await),
        "cancel_exchange" => {
            c::cancel_exchange(st(), arg(&a, "exchangeId")?);
            Ok(Value::Null)
        }
        "compact_chat" => out(c::compact_chat(app.clone(), st(), arg(&a, "chatId")?, arg(&a, "focus")?).await),

        // --- Bibliothèque ---
        "get_library" => out(c::get_library(st())),
        "create_folder" => out(c::create_folder(st(), arg(&a, "parentId")?, arg(&a, "name")?, arg(&a, "kind")?)),
        "rename_folder" => out(c::rename_folder(st(), arg(&a, "folderId")?, arg(&a, "name")?)),
        "move_folder" => out(c::move_folder(st(), arg(&a, "folderId")?, arg(&a, "parentId")?)),
        "delete_folder" => out(c::delete_folder(st(), arg(&a, "folderId")?)),
        "index_pdf" => out(c::index_pdf(st(), arg(&a, "pdfId")?, arg(&a, "pages")?)),
        "search_pdf" => out(c::search_pdf(st(), arg(&a, "pdfId")?, arg(&a, "query")?)),
        "update_pdf" => out(c::update_pdf(st(), arg(&a, "pdfId")?, arg(&a, "title")?, arg(&a, "folderId")?, arg(&a, "moveFolder")?)),
        "delete_pdf" => out(c::delete_pdf(st(), arg(&a, "pdfId")?)),
        "get_note" => out(c::get_note(st(), arg(&a, "noteId")?)),
        "save_note" => out(c::save_note(st(), arg(&a, "note")?)),
        "delete_note" => out(c::delete_note(st(), arg(&a, "noteId")?)),
        "append_to_note" => out(c::append_to_note(st(), arg(&a, "noteId")?, arg(&a, "text")?)),

        // --- Surlignage ---
        "list_highlights" => out(h::list_highlights(st(), arg(&a, "pdfId")?)),
        "add_highlight" => {
            out(h::add_highlight(st(), arg(&a, "pdfId")?, arg(&a, "page")?, arg(&a, "quote")?, arg(&a, "category")?, arg(&a, "note")?))
        }
        "delete_highlight" => out(h::delete_highlight(st(), arg(&a, "highlightId")?)),
        "clear_ai_highlights" => out(h::clear_ai_highlights(st(), arg(&a, "pdfId")?, arg(&a, "pageFrom")?, arg(&a, "pageTo")?)),
        "ai_highlight_pdf" => out(h::ai_highlight_pdf(app.clone(), arg(&a, "pdfId")?, arg(&a, "pageFrom")?, arg(&a, "pageTo")?).await),

        // --- Exercices ---
        "generate_exercises" => out(x::generate_exercises(app.clone(), arg(&a, "source")?, arg(&a, "count")?, arg(&a, "context")?).await),
        "list_exercise_sets" => out(x::list_exercise_sets(st())),
        "get_exercise_set" => out(x::get_exercise_set(st(), arg(&a, "setId")?)),
        "delete_exercise_set" => out(x::delete_exercise_set(st(), arg(&a, "setId")?)),
        "save_exercise_answers" => out(x::save_exercise_answers(st(), arg(&a, "setId")?, arg(&a, "answers")?)),
        "reset_exercise_set" => out(x::reset_exercise_set(st(), arg(&a, "setId")?)),
        "correct_exercises" => out(x::correct_exercises(app.clone(), st(), arg(&a, "setId")?, arg(&a, "answers")?).await),

        // --- Révision ---
        "list_cards_cmd" => out(s::list_cards_cmd(st(), arg(&a, "filter")?)),
        "due_cards" => out(s::due_cards(st(), arg(&a, "filter")?)),
        "review_card_cmd" => out(s::review_card_cmd(st(), arg(&a, "cardId")?, arg(&a, "rating")?)),
        "add_card" => out(s::add_card(st(), arg(&a, "card")?, arg(&a, "folderId")?, arg(&a, "pdfId")?, arg(&a, "noteId")?)),
        "update_card" => out(s::update_card(st(), arg(&a, "cardId")?, arg(&a, "front")?, arg(&a, "back")?)),
        "delete_card" => out(s::delete_card(st(), arg(&a, "cardId")?)),
        "list_quizzes_cmd" => out(s::list_quizzes_cmd(st())),
        "delete_quiz" => out(s::delete_quiz(st(), arg(&a, "quizId")?)),
        "record_quiz_answer" => {
            out(s::record_quiz_answer(st(), arg(&a, "quizId")?, arg(&a, "questionIndex")?, arg(&a, "answer")?, arg(&a, "score")?))
        }
        "missed_questions_cmd" => out(s::missed_questions_cmd(st())),
        "get_dashboard" => out(s::get_dashboard(st())),
        "generate_flashcards" => out(s::generate_flashcards(app.clone(), arg(&a, "source")?, arg(&a, "count")?).await),
        "card_from_selection" => out(s::card_from_selection(app.clone(), arg(&a, "text")?, arg(&a, "page")?, arg(&a, "pdfId")?).await),
        "generate_quiz" => out(s::generate_quiz(app.clone(), arg(&a, "source")?, arg(&a, "kind")?, arg(&a, "count")?).await),
        "lecture_to_course" => out(s::lecture_to_course(app.clone(), st(), arg(&a, "id")?, arg(&a, "transcript")?, arg(&a, "chapters")?).await),
        "transcribe_model_status" => out(t::transcribe_model_status(app.clone())),
        "transcribe_model_download" => out(t::transcribe_model_download(app.clone(), arg(&a, "name")?).await),
        "recording_start" => out(t::recording_start(app.clone(), arg(&a, "id")?)),
        "recording_chunk" => out(t::recording_chunk(app.clone(), arg(&a, "id")?, arg(&a, "seq")?, arg(&a, "pcm")?).await),
        "recording_finish" => out(t::recording_finish(app.clone(), arg(&a, "id")?)),
        "recording_get" => out(t::recording_get(app.clone(), arg(&a, "id")?)),
        "recording_list" => out(t::recording_list(app.clone())),
        "recording_update" => out(t::recording_update(app.clone(), arg(&a, "id")?, arg(&a, "transcript")?)),
        "recording_delete" => out(t::recording_delete(app.clone(), arg(&a, "id")?)),
        "photos_to_course" => out(s::photos_to_course(app.clone(), st(), arg(&a, "images")?, arg(&a, "chapters")?).await),
        // Cours vivants (« Ajouter au cours ») : aucun chemin de fichier n'est renvoyé.
        "course_status" => out(c::course_status(st(), arg(&a, "pdfId")?)),
        "course_version" => out(c::course_version(st(), arg(&a, "pdfId")?, arg(&a, "n")?)),
        "course_init" => out(c::course_init(st(), arg(&a, "pdfId")?, arg(&a, "markdown")?, arg(&a, "label")?)),
        "course_apply" => out(c::course_apply(st(), arg(&a, "pdfId")?, arg(&a, "baseN")?, arg(&a, "markdown")?, arg(&a, "label")?, arg(&a, "pdf")?)),
        "course_propose" => out(s::course_propose(app.clone(), st(), arg(&a, "pdfId")?, arg(&a, "text")?, arg(&a, "images")?, arg(&a, "source")?).await),
        "generate_note" => out(
            s::generate_note(app.clone(), st(), arg(&a, "noteId")?, arg(&a, "source")?, arg(&a, "format")?, arg(&a, "title")?).await,
        ),

        // --- Planning et Pomodoro ---
        "generate_plan" => out(crate::planner::generate_plan(app.clone(), arg(&a, "options")?).await),
        "list_exams_cmd" => out(crate::planner::list_exams_cmd(st())),
        "save_exam" => out(crate::planner::save_exam(st(), arg(&a, "exam")?)),
        "delete_exam" => out(crate::planner::delete_exam(st(), arg(&a, "examId")?)),
        "list_plan" => out(crate::planner::list_plan(st(), arg(&a, "from")?, arg(&a, "to")?)),
        "save_session" => out(crate::planner::save_session(st(), arg(&a, "session")?)),
        "set_session_done" => out(crate::planner::set_session_done(st(), arg(&a, "sessionId")?, arg(&a, "done")?)),
        "delete_session" => out(crate::planner::delete_session(st(), arg(&a, "sessionId")?)),
        "log_pomodoro" => out(crate::planner::log_pomodoro(
            st(),
            arg(&a, "day")?,
            arg(&a, "minutes")?,
            arg(&a, "label")?,
            arg(&a, "folderId")?,
            arg(&a, "sessionId")?,
        )),
        "get_pomodoro_stats" => out(crate::planner::get_pomodoro_stats(st(), arg(&a, "day")?)),

        _ => Err(format!("« {cmd} » n'est disponible que sur le PC.")),
    }
}

// ---------------------------------------------------------------------------
// Commandes de l'app de bureau (onglet Téléphone)
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct LanInfo {
    enabled: bool,
    running: bool,
    port: u16,
    ip: Option<String>,
    /// Lien encodé dans le QR code (ouvre Claudio dans le navigateur du téléphone, ou appaire l'app).
    url: Option<String>,
    clients: usize,
    error: Option<String>,
}

fn info(app: &AppHandle) -> AppResult<LanInfo> {
    let s = {
        let state = app.state::<AppState>();
        let conn = state.db()?;
        settings::load_with_token(&conn)?
    };
    let server = app.state::<LanServer>();
    let running = server.port();
    let ip = local_ip();
    let port = running.unwrap_or(s.lan_port);
    let last_error = server.last_error.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Ok(LanInfo {
        enabled: s.lan_enabled,
        running: running.is_some(),
        port,
        url: ip.as_ref().map(|ip| format!("http://{ip}:{port}/?t={}", s.lan_token)),
        ip,
        clients: server.clients.load(Ordering::SeqCst),
        error: last_error,
    })
}

#[tauri::command]
pub fn lan_status(app: AppHandle) -> AppResult<LanInfo> {
    info(&app)
}

/// Active / désactive le serveur (et change de port si demandé).
#[tauri::command]
pub async fn lan_set(app: AppHandle, enabled: bool, port: Option<u16>) -> AppResult<LanInfo> {
    {
        let state = app.state::<AppState>();
        let conn = state.db()?;
        let mut s = settings::load_with_token(&conn)?;
        s.lan_enabled = enabled;
        if let Some(p) = port.filter(|p| *p >= 1024) {
            s.lan_port = p;
        }
        settings::save(&conn, &s)?;
    }
    let server = app.state::<LanServer>();
    if enabled {
        if let Err(e) = start(&app).await {
            *server.last_error.lock().unwrap_or_else(|p| p.into_inner()) = Some(e.clone());
            return Err(AppError::other(e));
        }
    } else {
        server.stop();
    }
    info(&app)
}

/// Nouveau jeton : les téléphones déjà appairés sont déconnectés et doivent rescanner le QR code.
#[tauri::command]
pub async fn lan_new_token(app: AppHandle) -> AppResult<LanInfo> {
    let enabled = {
        let state = app.state::<AppState>();
        let conn = state.db()?;
        let mut s = settings::load(&conn)?;
        s.lan_token = settings::random_token();
        settings::save(&conn, &s)?;
        s.lan_enabled
    };
    if enabled {
        start(&app).await.map_err(AppError::other)?;
    }
    info(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_compare() {
        assert!(same("abc123", "abc123"));
        assert!(!same("abc123", "abc124"));
        assert!(!same("abc", "abcd"));
    }

    #[test]
    fn token_from_query() {
        let uri: Uri = "/api/ws?x=1&t=deadbeef".parse().unwrap();
        assert_eq!(token_of(&HeaderMap::new(), &uri).as_deref(), Some("deadbeef"));
        let mut h = HeaderMap::new();
        h.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer cafe"));
        assert_eq!(token_of(&h, &"/api/ping".parse().unwrap()).as_deref(), Some("cafe"));
    }
}
