use config::{get_app_config, get_config_path, set_app_config, AppConfig};

mod config;
pub mod feasibility;
pub mod relaunch;

#[tokio::main]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub async fn run() {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        tauri::Builder::default()
            .manage(feasibility::BenchBuffer::default())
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
                load_settings,
                save_settings,
                schedule_relaunch_after_update,
            ])
            .run(tauri::generate_context!())
            .expect("error while running tauri application");
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        tauri::Builder::default()
            .manage(feasibility::BenchBuffer::default())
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
                load_settings,
                save_settings,
                schedule_relaunch_after_update,
            ])
            .run(tauri::generate_context!())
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
