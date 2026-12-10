pub mod commands;
pub mod markdown;
pub mod models;
pub mod settings;
mod watch;

use commands::{load_file, resolve_file_path, save_current_board, OpenFiles};
use settings::{load_settings, save_settings};
use tauri::{Manager, WindowEvent};
use watch::BoardMonitor;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let files = OpenFiles::default();
            let focused = app
                .get_webview_window("main")
                .is_some_and(|window| window.is_focused().unwrap_or(false));
            app.manage(BoardMonitor::start(files.clone(), focused)?);
            app.manage(files);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let Some(monitor) = window.try_state::<BoardMonitor>() {
                match event {
                    WindowEvent::Focused(focused) => monitor.focus(*focused),
                    WindowEvent::Destroyed => monitor.stop(),
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_file,
            resolve_file_path,
            save_current_board,
            watch::set_active_board,
            load_settings,
            save_settings
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
