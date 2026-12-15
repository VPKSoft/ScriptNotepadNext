//! Commands for the scripts in the scripts folder of the data folder. The engine is in the
//! `notepad_scripts` crate; TypeScript scripts run in the user interface.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use notepad_scripts::csharp::{find_host, IDLE};
use notepad_scripts::{CsharpHost, Failure, FailureKind, Language, Script, Template};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::session::{data_dir, CommandError, CommandResult};

/// The path of the C# host's executable, if it isn't in one of the usual places.
const HOST_VARIABLE: &str = "SCRIPTNOTEPAD_CSHARP_HOST";
const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Scripts {
    /// Created when the first C# script is run.
    csharp: OnceLock<CsharpHost>,
    cancel: Mutex<Arc<AtomicBool>>,
}

impl Scripts {
    fn csharp(&self, app: &AppHandle) -> &CsharpHost {
        self.csharp
            .get_or_init(|| CsharpHost::new(host_executable(app), IDLE))
    }
}

/// The C# host: given by an environment variable, installed with the program, or built in `target/csharp-host` when
/// developing.
fn host_executable(app: &AppHandle) -> Option<PathBuf> {
    if let Some(path) = std::env::var_os(HOST_VARIABLE) {
        return Some(PathBuf::from(path));
    }
    let mut folders = Vec::new();
    if let Ok(resources) = app.path().resource_dir() {
        folders.push(resources.join("csharp-host"));
    }
    if let Some(program) = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(PathBuf::from))
    {
        folders.push(program.join("csharp-host"));
        if let Some(parent) = program.parent() {
            folders.push(parent.join("csharp-host"));
        }
    }
    folders.iter().find_map(|folder| find_host(folder))
}

/// The scripts folder, created if needed. Canonical, as the paths of the tabs are.
fn folder(app: &AppHandle) -> CommandResult<PathBuf> {
    let folder = data_dir(app)?.join("scripts");
    std::fs::create_dir_all(&folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    Ok(dunce::canonicalize(&folder).unwrap_or(folder))
}

#[derive(Serialize)]
pub struct ScriptList {
    folder: PathBuf,
    scripts: Vec<Script>,
}

#[tauri::command(async)]
pub fn scripts_list(app: AppHandle) -> CommandResult<ScriptList> {
    let folder = folder(&app)?;
    let scripts =
        notepad_scripts::list(&folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    Ok(ScriptList { folder, scripts })
}

/// Creates a script from a template and returns its path.
#[tauri::command(async)]
pub fn script_create(template: Template, name: String, app: AppHandle) -> CommandResult<PathBuf> {
    let folder = folder(&app)?;
    notepad_scripts::create(&folder, template, name.trim())
        .map_err(|error| format!("{}: {error}", folder.display()).into())
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunResult {
    Done { text: String },
    Failed { failure: Failure },
}

/// Runs a C# or command script on a text.
///
/// `code` is the text of the script when it is open in a tab, because it may have changes that
/// haven't been saved. `file` is the file of the tab whose text is changed.
#[tauri::command(async)]
pub fn script_run(
    path: PathBuf,
    code: Option<String>,
    text: String,
    file: Option<String>,
    app: AppHandle,
    scripts: State<'_, Scripts>,
) -> CommandResult<RunResult> {
    let cancel = {
        let mut current = scripts
            .cancel
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        current.store(true, Ordering::Relaxed);
        *current = Arc::default();
        current.clone()
    };
    let folder = folder(&app)?;
    let all = notepad_scripts::list(&folder).map_err(|error| error.to_string())?;
    let script = all.into_iter().find(|script| script.path == path);
    let script = script.ok_or_else(|| {
        CommandError::translated(
            "scriptMissing",
            [("path", path.display().to_string())],
            format!("{}: the script doesn't exist", path.display()),
        )
    })?;
    let result = match script.language {
        Language::Csharp => {
            let code = match code {
                Some(code) => code,
                None => std::fs::read_to_string(&path)
                    .map_err(|error| format!("{}: {error}", path.display()))?,
            };
            let lines = script.gets_lines(&code);
            scripts
                .csharp(&app)
                .run(&code, lines, &text, TIMEOUT, &cancel)
        }
        Language::Command => run_command(&script, code, &text, file.as_deref(), &app, &cancel),
        Language::Typescript => Err(Failure::new(
            FailureKind::Start,
            "TypeScript scripts run in the window",
        )),
    };
    Ok(match result {
        Ok(text) => RunResult::Done { text },
        Err(failure) => RunResult::Failed { failure },
    })
}

fn run_command(
    script: &Script,
    code: Option<String>,
    text: &str,
    file: Option<&str>,
    app: &AppHandle,
    cancel: &AtomicBool,
) -> Result<String, Failure> {
    let command = script.command.as_deref().unwrap_or_default();
    let Some(code) = code else {
        return notepad_scripts::run_command(command, &script.path, file, text, TIMEOUT, cancel);
    };
    // The changes in the tab are run from a copy with the same name, so that the program sees the
    // same file type.
    let failure =
        |error: &dyn std::fmt::Display| Failure::new(FailureKind::Start, error.to_string());
    let copies = data_dir(app)
        .map_err(|error| failure(&error))?
        .join("script-copies");
    std::fs::create_dir_all(&copies).map_err(|error| failure(&error))?;
    let copy = copies.join(script.path.file_name().unwrap_or_default());
    std::fs::write(&copy, code).map_err(|error| failure(&error))?;
    let result = notepad_scripts::run_command(command, &copy, file, text, TIMEOUT, cancel);
    let _ = std::fs::remove_file(&copy);
    result
}

/// The text of a script file, for running a TypeScript script.
#[tauri::command(async)]
pub fn script_read(path: PathBuf) -> CommandResult<String> {
    std::fs::read_to_string(&path).map_err(|error| format!("{}: {error}", path.display()).into())
}

/// Shows the scripts folder in the file manager.
#[tauri::command(async)]
pub fn scripts_open_folder(app: AppHandle) -> CommandResult<()> {
    let folder = folder(&app)?;
    let program = if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    // Explorer's exit code is 1 even when it succeeds, so it isn't checked.
    std::process::Command::new(program)
        .arg(&folder)
        .spawn()
        .map(drop)
        .map_err(|error| format!("{program}: {error}").into())
}

/// Stops the script that is running.
#[tauri::command]
pub fn script_cancel(scripts: State<'_, Scripts>) {
    scripts
        .cancel
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .store(true, Ordering::Relaxed);
}
