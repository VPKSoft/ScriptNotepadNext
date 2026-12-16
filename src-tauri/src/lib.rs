use config::{get_app_config, get_config_path, set_app_config, AppConfig};

#[cfg(desktop)]
use tauri::Emitter;
use tauri::Manager;

mod closing;
mod config;
pub mod feasibility;
mod files;
mod language_servers;
pub mod relaunch;
mod scripts;
mod search;
mod session;
mod updates;

#[tokio::main]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub async fn run() {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        tauri::Builder::default()
            .manage(feasibility::BenchBuffer::default())
            .manage(session::Sessions::default())
            .manage(closing::Closing::default())
            .manage(search::Searches::default())
            .manage(scripts::Scripts::default())
            .manage(files::PendingFiles::from_arguments())
            .manage(files::KnownChanges::default())
            .manage(language_servers::LanguageServers::default())
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_os::init())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_shell::init())
            .plugin(tauri_plugin_updater::Builder::default().build())
            .invoke_handler(tauri::generate_handler![
                feasibility::bench_autorun,
                feasibility::bench_uptime,
                feasibility::bench_receive_raw,
                feasibility::bench_receive_json,
                feasibility::bench_send_raw,
                feasibility::bench_write_atomic,
                feasibility::bench_report,
                closing::close_acknowledge,
                closing::close_finish,
                session::session_open,
                session::session_list,
                session::session_create,
                session::session_rename,
                session::session_switch,
                session::tab_add,
                session::tab_close,
                session::tab_reopen,
                session::tab_activate,
                session::tab_set_view_state,
                session::buffer_load,
                session::buffer_save,
                session::session_delete,
                session::tab_rename,
                session::tab_move,
                session::tab_set_language,
                files::files_take_pending,
                files::file_open,
                files::file_save,
                files::file_reload,
                files::file_read_text,
                files::file_keep,
                files::files_check,
                files::tab_set_format,
                files::recent_clear,
                scripts::scripts_list,
                scripts::script_create,
                scripts::command_script_run,
                scripts::script_read,
                scripts::script_cancel,
                scripts::scripts_open_folder,
                language_servers::language_server_start,
                language_servers::language_server_send,
                language_servers::language_server_stop,
                search::search_tab,
                search::search_list,
                search::search_cancel,
                search::search_history_load,
                search::search_history_save,
                search::replace_in_tab,
                search::replace_in_files,
                search::replace_can_revert,
                search::replace_revert,
                load_settings,
                save_settings,
                schedule_relaunch_after_update,
            ])
            .run(tauri::generate_context!())
            .expect("error while running tauri application");
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let mut builder = tauri::Builder::default();
        // Must be the first plugin. The variables are for tests, which run beside a normal instance.
        let separate = [session::DATA_DIR_VARIABLE, "FEASIBILITY_REPORT"]
            .iter()
            .any(|name| std::env::var_os(name).is_some());
        if !separate || std::env::var_os("SCRIPTNOTEPAD_SINGLE_INSTANCE").is_some() {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
                app.state::<files::PendingFiles>().add(args, &cwd);
                let _ = app.emit(files::OPEN_FILES, ());
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }));
        }
        builder
            .on_window_event(closing::on_window_event)
            .manage(feasibility::BenchBuffer::default())
            .manage(session::Sessions::default())
            .manage(closing::Closing::default())
            .manage(search::Searches::default())
            .manage(scripts::Scripts::default())
            .manage(files::PendingFiles::from_arguments())
            .manage(files::KnownChanges::default())
            .manage(language_servers::LanguageServers::default())
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_shell::init())
            .plugin(tauri_plugin_updater::Builder::default().build())
            .plugin(tauri_plugin_os::init())
            // The frontend restores the window state only when the "save window state" setting is enabled,
            // so the plugin must not restore it automatically when the window is created.
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .skip_initial_state("main")
                    .build(),
            )
            .invoke_handler(tauri::generate_handler![
                feasibility::bench_autorun,
                feasibility::bench_uptime,
                feasibility::bench_receive_raw,
                feasibility::bench_receive_json,
                feasibility::bench_send_raw,
                feasibility::bench_write_atomic,
                feasibility::bench_report,
                closing::close_acknowledge,
                closing::close_finish,
                session::session_open,
                session::session_list,
                session::session_create,
                session::session_rename,
                session::session_switch,
                session::tab_add,
                session::tab_close,
                session::tab_reopen,
                session::tab_activate,
                session::tab_set_view_state,
                session::buffer_load,
                session::buffer_save,
                session::session_delete,
                session::tab_rename,
                session::tab_move,
                session::tab_set_language,
                files::files_take_pending,
                files::file_open,
                files::file_save,
                files::file_reload,
                files::file_read_text,
                files::file_keep,
                files::files_check,
                files::tab_set_format,
                files::recent_clear,
                scripts::scripts_list,
                scripts::script_create,
                scripts::command_script_run,
                scripts::script_read,
                scripts::script_cancel,
                scripts::scripts_open_folder,
                language_servers::language_server_start,
                language_servers::language_server_send,
                language_servers::language_server_stop,
                search::search_tab,
                search::search_list,
                search::search_cancel,
                search::search_history_load,
                search::search_history_save,
                search::replace_in_tab,
                search::replace_in_files,
                search::replace_can_revert,
                search::replace_revert,
                load_settings,
                save_settings,
                schedule_relaunch_after_update,
            ])
            .run(updates::context(tauri::generate_context!()))
            .expect("error while running tauri application");
    }
}

/// Loads the application settings requested by the frontend.
///
/// # Returns
/// Application settings.
#[tauri::command(async)]
async fn load_settings(app_handle: tauri::AppHandle) -> AppConfig {
    let cfg_path = get_config_path(&app_handle).await;
    get_app_config(&cfg_path).await
}

/// Saves the settings passed from the frontend.
///
/// # Arguments
///
/// `config` - the application configuration.
///
/// # Returns
/// `true` if the settings were saved successfully; `false` otherwise.
#[tauri::command(async)]
async fn save_settings(config: AppConfig, app_handle: tauri::AppHandle) -> bool {
    let cfg_path = get_config_path(&app_handle).await;
    set_app_config(&cfg_path, config).await
}

/// Starts a watcher that relaunches the application once the update is installed. The frontend
/// calls this right before installing the update, which exits the application on Windows.
#[tauri::command]
fn schedule_relaunch_after_update() -> Result<(), String> {
    relaunch::schedule_after_update()
}
