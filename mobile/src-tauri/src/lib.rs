//! Coquille mobile de Claudio : la même interface que sur le PC, compilée en mode « distant ».
//! Aucune IA ne tourne sur le téléphone : tout passe par le serveur Wi-Fi de Claudio sur le PC.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_notification::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder.run(tauri::generate_context!()).expect("erreur au lancement de Claudio");
}
