// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri_app_lib::feasibility::mark_start();
    if tauri_app_lib::relaunch::run_watcher_if_requested() {
        return;
    }
    tauri_app_lib::run()
}
