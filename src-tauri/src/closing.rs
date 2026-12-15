//! Closes the window only after the user interface has saved the latest changes.
//!
//! Every way to close the window (title bar, menu, Alt+F4, taskbar) ends up here. The window stays
//! open, the user interface gets [`SAVE_AND_CLOSE`], and answers with [`close_acknowledge`] at once
//! and [`close_finish`] when everything has been saved. Without the first answer it is not
//! responding, and the window is closed anyway.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{Emitter, Manager, State, WebviewWindow, Window, WindowEvent};

/// The event that asks the user interface to save and close.
const SAVE_AND_CLOSE: &str = "save-and-close";

/// How long to wait for the first answer.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Closing {
    acknowledged: AtomicBool,
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let closing = window.state::<Closing>();
    closing.acknowledged.store(false, Ordering::SeqCst);
    if window.emit(SAVE_AND_CLOSE, ()).is_err() {
        return;
    }
    api.prevent_close();

    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(ANSWER_TIMEOUT);
        let closing = window.state::<Closing>();
        if !closing.acknowledged.load(Ordering::SeqCst) {
            let _ = window.destroy();
        }
    });
}

/// The user interface has started saving, or asks the user what to do if it failed.
#[tauri::command]
pub fn close_acknowledge(closing: State<'_, Closing>) {
    closing.acknowledged.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn close_finish(window: WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|e| e.to_string())
}
