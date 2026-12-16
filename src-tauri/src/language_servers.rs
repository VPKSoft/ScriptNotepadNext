//! Starts the language servers the user has installed and passes their messages to the user
//! interface, which speaks the protocol (`src/editor/LanguageClient.ts`). Finding a server and the
//! framing of the messages are in the `notepad_language_servers` crate.

use std::collections::HashMap;
use std::io::{BufReader, BufWriter};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use notepad_language_servers::framing::{read_message, write_message};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::session::{data_dir, CommandResult};

/// The event of a message from a server.
const MESSAGE: &str = "language-server-message";
/// The event of a server that has stopped.
const EXIT: &str = "language-server-exit";

struct Running {
    child: Child,
    input: Arc<Mutex<BufWriter<ChildStdin>>>,
}

#[derive(Default)]
pub struct LanguageServers {
    next: AtomicU32,
    running: Mutex<HashMap<u32, Running>>,
}

impl Drop for LanguageServers {
    fn drop(&mut self) {
        let running = self
            .running
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner);
        for server in running.values_mut() {
            let _ = server.child.kill();
        }
    }
}

#[derive(Clone, Serialize)]
struct Message {
    id: u32,
    message: String,
}

#[derive(Clone, Serialize)]
struct Exit {
    id: u32,
}

/// Starts the server of a language and returns its id, or `None` if the user has none installed.
#[tauri::command(async)]
pub fn language_server_start(
    language: String,
    app: AppHandle,
    servers: State<'_, LanguageServers>,
) -> CommandResult<Option<u32>> {
    if !cfg!(desktop) {
        return Ok(None);
    }
    let logs = data_dir(&app)?.join("logs").join("language-servers");
    let places = notepad_language_servers::Places::of_system();
    let Some(server) =
        notepad_language_servers::find(&language, &places, &logs, std::process::id())
    else {
        return Ok(None);
    };
    let mut command = std::process::Command::new(&server.program);
    command
        .args(&server.arguments)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("{}: {error}", server.program.display()))?;
    let (Some(input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        return Err("The language server has no standard input or output".into());
    };
    let id = servers.next.fetch_add(1, Ordering::Relaxed);
    let input = Arc::new(Mutex::new(BufWriter::new(input)));
    servers
        .running
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(id, Running { child, input });

    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        while let Ok(Some(message)) = read_message(&mut reader) {
            if app.emit(MESSAGE, Message { id, message }).is_err() {
                break;
            }
        }
        let _ = app.emit(EXIT, Exit { id });
    });
    Ok(Some(id))
}

/// Sends a JSON-RPC message to a server.
#[tauri::command(async)]
pub fn language_server_send(
    id: u32,
    message: String,
    servers: State<'_, LanguageServers>,
) -> CommandResult<()> {
    // Not holding the lock of the list while writing, which may wait for the server.
    let input = servers
        .running
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&id)
        .map(|server| server.input.clone())
        .ok_or("The language server has stopped")?;
    let mut input = input.lock().unwrap_or_else(PoisonError::into_inner);
    write_message(&mut *input, &message).map_err(|error| error.to_string().into())
}

/// Stops a server. Its process is killed, so ask it to exit first.
#[tauri::command(async)]
pub fn language_server_stop(id: u32, servers: State<'_, LanguageServers>) {
    let removed = servers
        .running
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&id);
    if let Some(mut server) = removed {
        let _ = server.child.kill();
        let _ = server.child.wait();
    }
}
