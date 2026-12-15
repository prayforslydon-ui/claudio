//! Coquille mobile de Claudio : la même interface que sur le PC, compilée en mode « distant ».
//! Aucune IA ne tourne sur le téléphone : tout passe par le serveur Wi-Fi de Claudio sur le PC.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_websocket::init())
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Claudio");
}
