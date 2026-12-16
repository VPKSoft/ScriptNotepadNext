//! Commands for the scripts in the scripts folder of the data folder. The engine is in the
//! `notepad_scripts` crate; TypeScript and JavaScript scripts run in the user interface.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use notepad_scripts::{Failure, FailureKind, Language, Script, Tab, Template};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::session::{data_dir, CommandError, CommandResult};

const TIMEOUT: Duration = Duration::from_secs(30);
/// Mobile systems can't run other programs.
const COMMANDS: bool = cfg!(desktop);

#[derive(Default)]
pub struct Scripts {
    cancel: Mutex<Arc<AtomicBool>>,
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
    let scripts = notepad_scripts::list(&folder, COMMANDS)
        .map_err(|error| format!("{}: {error}", folder.display()))?;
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
    /// The new texts, one for each text the script got.
    Done {
        texts: Vec<String>,
    },
    Failed {
        failure: Failure,
    },
}

/// The tab whose text a command script changes.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetTab {
    file: Option<String>,
    /// "lf", "crlf" or "cr".
    eol: String,
    language_id: String,
}

/// Runs a command script once for each text, for example for each selection.
///
/// `code` is the text of the script when it is open in a tab, because it may have changes that
/// haven't been saved.
#[tauri::command(async)]
pub fn command_script_run(
    path: PathBuf,
    code: Option<String>,
    texts: Vec<String>,
    tab: TargetTab,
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
    let all = notepad_scripts::list(&folder, COMMANDS).map_err(|error| error.to_string())?;
    let script = all
        .into_iter()
        .find(|script| script.path == path && script.language == Language::Command);
    let script = script.ok_or_else(|| {
        CommandError::translated(
            "scriptMissing",
            [("path", path.display().to_string())],
            format!("{}: the script doesn't exist", path.display()),
        )
    })?;
    let tab = Tab {
        file: tab.file.as_deref(),
        eol: &tab.eol,
        language: &tab.language_id,
    };
    Ok(
        match run_command(&script, code, &texts, &tab, &app, &cancel) {
            Ok(texts) => RunResult::Done { texts },
            Err(failure) => RunResult::Failed { failure },
        },
    )
}

fn run_command(
    script: &Script,
    code: Option<String>,
    texts: &[String],
    tab: &Tab,
    app: &AppHandle,
    cancel: &AtomicBool,
) -> Result<Vec<String>, Failure> {
    let command = script.command.as_deref().unwrap_or_default();
    let run_all = |path: &std::path::Path| {
        texts
            .iter()
            .map(|text| notepad_scripts::run_command(command, path, tab, text, TIMEOUT, cancel))
            .collect()
    };
    let Some(code) = code else {
        return run_all(&script.path);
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
    let result = run_all(&copy);
    let _ = std::fs::remove_file(&copy);
    result
}

/// The text of a script file, for running a TypeScript or JavaScript script.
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
