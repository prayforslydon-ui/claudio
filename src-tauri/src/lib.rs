mod commands;
mod compressor;
mod context_store;
mod course;
mod db;
mod docx;
mod error;
mod exercises;
mod highlights;
mod fsrs;
mod keys;
mod lan;
mod library;
mod orchestrator;
mod planner;
mod pricing;
mod prompts;
mod providers;
mod settings;
mod sse;
mod state;
mod study;
mod transcribe;
mod transcribe_util;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // %APPDATA%\com.claudio.desktop\ sous Windows : base SQLite, PDF importés, bac à sable des CLI.
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let conn = db::open(&dir.join("claudio.db"))?;
            app.manage(state::AppState::new(conn, dir)?);
            // Serveur Wi-Fi pour le téléphone (démarre seulement s'il a été activé).
            lan::install(app.handle());
            // Rappels de révision (séances, examens à venir).
            planner::start_reminders(app.handle());

            // Icône dans la zone de notification Windows.
            let open = MenuItem::with_id(app, "open", "Ouvrir Claudio", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("claudio-tray")
                .tooltip("Claudio")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::default_fusion_prompt,
            commands::key_status,
            commands::save_api_key,
            commands::delete_api_key,
            commands::test_api_key,
            commands::list_models,
            commands::list_chats,
            commands::get_exchanges,
            commands::rename_chat,
            commands::delete_chat,
            commands::set_chat_flags,
            commands::get_chat_stats,
            commands::send_message,
            commands::get_raw_input,
            commands::fuse_exchange,
            commands::cancel_exchange,
            commands::compact_chat,
            commands::cli_status,
            commands::open_cli_login,
            commands::test_cli,
            commands::install_cli,
            commands::get_library,
            commands::create_folder,
            commands::rename_folder,
            commands::move_folder,
            commands::delete_folder,
            commands::import_pdf_paths,
            commands::import_pdf_bytes,
            commands::read_pdf,
            commands::index_pdf,
            commands::search_pdf,
            commands::update_pdf,
            commands::delete_pdf,
            commands::get_note,
            commands::save_note,
            commands::delete_note,
            commands::append_to_note,
            commands::write_text_file,
            commands::save_pdf_copy,
            commands::extract_docx,
            exercises::generate_exercises,
            exercises::list_exercise_sets,
            exercises::get_exercise_set,
            exercises::delete_exercise_set,
            exercises::save_exercise_answers,
            exercises::reset_exercise_set,
            exercises::correct_exercises,
            highlights::list_highlights,
            highlights::add_highlight,
            highlights::delete_highlight,
            highlights::clear_ai_highlights,
            highlights::ai_highlight_pdf,
            lan::lan_status,
            lan::lan_set,
            lan::lan_new_token,
            planner::generate_plan,
            planner::list_exams_cmd,
            planner::save_exam,
            planner::delete_exam,
            planner::list_plan,
            planner::save_session,
            planner::set_session_done,
            planner::delete_session,
            planner::log_pomodoro,
            planner::get_pomodoro_stats,
            planner::notify_now,
            study::list_cards_cmd,
            study::due_cards,
            study::review_card_cmd,
            study::add_card,
            study::update_card,
            study::delete_card,
            study::export_anki,
            study::list_quizzes_cmd,
            study::delete_quiz,
            study::record_quiz_answer,
            study::missed_questions_cmd,
            study::get_dashboard,
            study::generate_flashcards,
            study::card_from_selection,
            study::generate_quiz,
            study::generate_note,
            study::photos_to_course,
            study::course_propose,
            commands::course_status,
            commands::course_version,
            commands::course_init,
            commands::course_apply,
            study::lecture_to_course,
            transcribe::transcribe_model_status,
            transcribe::transcribe_model_download,
            transcribe::recording_start,
            transcribe::recording_chunk,
            transcribe::recording_finish,
            transcribe::recording_get,
            transcribe::recording_list,
            transcribe::recording_update,
            transcribe::recording_delete,
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Claudio");
}
