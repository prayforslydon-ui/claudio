//! Coquille mobile de Claudio : la même interface que sur le PC, compilée en mode « distant ».
//! Aucune IA ne tourne sur le téléphone : tout passe par le serveur Wi-Fi de Claudio sur le PC.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, UdpSocket};
use std::time::{Duration, Instant};

#[tauri::command]
fn debug_lan_probe(base: String, token: String) -> String {
    let mut out = Vec::new();
    let stripped = base
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or("");
    out.push(format!("target={stripped}"));

    let addr: SocketAddr = match stripped.parse() {
        Ok(a) => a,
        Err(e) => {
            out.push(format!("parse_addr=ERR({e})"));
            return out.join("\n");
        }
    };

    // 1. Quelle interface/IP Android choisit pour joindre le PC (Wi-Fi vs VPN vs 4G)
    match UdpSocket::bind("0.0.0.0:0") {
        Ok(sock) => match sock.connect(addr) {
            Ok(()) => match sock.local_addr() {
                Ok(la) => out.push(format!("udp_route_local_ip={}", la.ip())),
                Err(e) => out.push(format!("udp_local_addr=ERR({e})")),
            },
            Err(e) => out.push(format!("udp_connect=ERR(kind={:?}, os={:?}, {e})", e.kind(), e.raw_os_error())),
        },
        Err(e) => out.push(format!("udp_bind=ERR(kind={:?}, os={:?}, {e})", e.kind(), e.raw_os_error())),
    }

    // 2. Connexion TCP brute (4s max) avec code errno exact
    let t0 = Instant::now();
    match TcpStream::connect_timeout(&addr, Duration::from_secs(4)) {
        Ok(mut stream) => {
            let ms = t0.elapsed().as_millis();
            let local = stream.local_addr().map(|a| a.to_string()).unwrap_or_else(|_| "?".into());
            out.push(format!("tcp_connect=OK({ms}ms, local={local})"));
            let _ = stream.set_read_timeout(Some(Duration::from_secs(4)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
            let req = format!(
                "GET /api/ping HTTP/1.1\r\nHost: {stripped}\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n"
            );
            if let Err(e) = stream.write_all(req.as_bytes()) {
                out.push(format!("raw_http_write=ERR({e})"));
            } else {
                let mut buf = [0u8; 512];
                match stream.read(&mut buf) {
                    Ok(n) => {
                        let resp = String::from_utf8_lossy(&buf[..n]).replace("\r\n", " | ");
                        out.push(format!("raw_http_resp={resp}"));
                    }
                    Err(e) => out.push(format!("raw_http_read=ERR(kind={:?}, os={:?}, {e})", e.kind(), e.raw_os_error())),
                }
            }
        }
        Err(e) => {
            let ms = t0.elapsed().as_millis();
            out.push(format!(
                "tcp_connect=ERR({ms}ms, kind={:?}, os={:?}, msg={e})",
                e.kind(),
                e.raw_os_error()
            ));
        }
    }

    out.join("\n")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_websocket::init())
        .invoke_handler(tauri::generate_handler![debug_lan_probe])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Claudio");
}
