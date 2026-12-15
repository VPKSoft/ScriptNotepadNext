//! Commands for the open tabs. The contents are kept by the `notepad_storage` crate.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use notepad_storage::{Recovery, SessionInfo, SessionView, Store};
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

/// Uses another folder, for tests. Also allows running beside another instance.
pub const DATA_DIR_VARIABLE: &str = "SCRIPTNOTEPAD_DATA_DIR";

/// The number of closed tabs to keep for reopening in each session.
const CLOSED_TABS: usize = 100;

/// The store is opened by [`session_open`], so that the user interface can show a failure.
#[derive(Default)]
pub struct Sessions(Mutex<Option<Store>>);

pub type CommandResult<T> = Result<T, String>;

#[derive(Serialize)]
pub struct OpenedSession {
    epoch: u64,
    session: SessionView,
    recovery: Recovery,
}

impl Sessions {
    fn guard(&self) -> MutexGuard<'_, Option<Store>> {
        // The store changes its state only after a successful write, so it is usable after a panic.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn with<T>(
        &self,
        action: impl FnOnce(&mut Store) -> notepad_storage::Result<T>,
    ) -> CommandResult<T> {
        let mut guard = self.guard();
        let store = guard.as_mut().ok_or("No session is open")?;
        action(store).map_err(|e| e.to_string())
    }

    pub fn change(
        &self,
        action: impl FnOnce(&mut Store) -> notepad_storage::Result<()>,
    ) -> CommandResult<SessionView> {
        self.with(|store| {
            action(store)?;
            Ok(store.view())
        })
    }
}

pub fn data_dir(app: &AppHandle) -> CommandResult<PathBuf> {
    match std::env::var_os(DATA_DIR_VARIABLE) {
        Some(path) => Ok(PathBuf::from(path)),
        // Not the roaming folder: the contents can be large and belong to this computer.
        None => app.path().app_local_data_dir().map_err(|e| e.to_string()),
    }
}

/// Opens the session used last. Called every time the user interface is loaded.
#[tauri::command(async)]
pub fn session_open(
    default_name: String,
    app: AppHandle,
    sessions: State<'_, Sessions>,
) -> CommandResult<OpenedSession> {
    let mut guard = sessions.guard();
    if guard.is_none() {
        let store = Store::open(&data_dir(&app)?, &default_name, CLOSED_TABS);
        *guard = Some(store.map_err(|e| e.to_string())?);
    }
    let store = guard.as_mut().ok_or("No session is open")?;
    Ok(OpenedSession {
        epoch: store.begin_epoch(),
        session: store.view(),
        recovery: store.take_recovery(),
    })
}

#[tauri::command(async)]
pub fn session_list(sessions: State<'_, Sessions>) -> CommandResult<Vec<SessionInfo>> {
    sessions.with(|store| store.sessions())
}

#[tauri::command(async)]
pub fn session_create(name: String, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.create_session(&name))
}

#[tauri::command(async)]
pub fn session_rename(name: String, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.rename_session(&name))
}

#[tauri::command(async)]
pub fn session_delete(id: Uuid, sessions: State<'_, Sessions>) -> CommandResult<()> {
    sessions.with(|store| store.delete_session(id))
}

/// Opens another session and returns it with what had to be repaired in it.
#[tauri::command(async)]
pub fn session_switch(
    id: Uuid,
    sessions: State<'_, Sessions>,
) -> CommandResult<(SessionView, Recovery)> {
    sessions.with(|store| {
        store.switch_session(id)?;
        Ok((store.view(), store.take_recovery()))
    })
}

#[tauri::command(async)]
pub fn tab_add(title: String, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.add_tab(title).map(drop))
}

#[tauri::command(async)]
pub fn tab_close(id: Uuid, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.close_tab(id))
}

#[tauri::command(async)]
pub fn tab_reopen(id: Uuid, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.reopen_tab(id))
}

#[tauri::command(async)]
pub fn tab_activate(id: Uuid, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.set_active(id))
}

#[tauri::command(async)]
pub fn tab_rename(
    id: Uuid,
    title: String,
    sessions: State<'_, Sessions>,
) -> CommandResult<SessionView> {
    sessions.change(|store| store.set_title(id, title))
}

#[tauri::command(async)]
pub fn tab_move(
    id: Uuid,
    index: usize,
    sessions: State<'_, Sessions>,
) -> CommandResult<SessionView> {
    sessions.change(|store| store.move_tab(id, index))
}

#[tauri::command(async)]
pub fn tab_set_language(
    id: Uuid,
    language: String,
    sessions: State<'_, Sessions>,
) -> CommandResult<SessionView> {
    sessions.change(|store| store.set_language(id, language))
}

#[tauri::command(async)]
pub fn tab_set_view_state(
    id: Uuid,
    view_state: serde_json::Value,
    sessions: State<'_, Sessions>,
) -> CommandResult<()> {
    sessions.with(|store| store.set_view_state(id, view_state))
}

#[tauri::command(async)]
pub fn buffer_load(id: Uuid, sessions: State<'_, Sessions>) -> CommandResult<Response> {
    sessions.with(|store| store.load_buffer(id).map(Response::new))
}

/// Saves the contents of a tab. The body is the text as UTF-8 and the rest is in the headers.
#[tauri::command(async)]
pub fn buffer_save(request: Request<'_>, sessions: State<'_, Sessions>) -> CommandResult<()> {
    let InvokeBody::Raw(text) = request.body() else {
        return Err("The contents must be sent as bytes".into());
    };
    let id = header(&request, "id")?;
    let epoch = header(&request, "epoch")?;
    let revision = header(&request, "revision")?;
    let modified = header(&request, "modified")?;
    sessions.with(|store| {
        store
            .save_buffer(id, epoch, revision, modified, text)
            .map(drop)
    })
}

fn header<T: std::str::FromStr>(request: &Request<'_>, name: &str) -> CommandResult<T> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok()?.parse().ok())
        .ok_or_else(|| format!("The header {name} is missing or invalid"))
}
