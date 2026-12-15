//! Commands for opening, saving and watching the user's files.
//!
//! Files are read and written without holding the lock of [`Sessions`], so that a slow disk doesn't
//! stop the automatic saving of the other tabs.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use notepad_documents::{file, text, Check, Decoded, Encoding, Format, Stamp, Unmappable};
use notepad_storage::{FileVersion, SessionView};
use serde::Serialize;
use tauri::State;
use uuid::Uuid;

use crate::session::{CommandError, CommandResult, Sessions};

/// Tells the user interface that [`files_take_pending`] has something.
#[cfg(desktop)]
pub const OPEN_FILES: &str = "open-files";

/// The user is asked before opening a file larger than this.
const LARGE: u64 = 50 * 1024 * 1024;

/// The longest text the web view can handle is about 512 million characters, and the editor needs
/// several copies of it.
pub const TOO_LARGE: u64 = 256 * 1024 * 1024;

/// The files given when starting the application, until the user interface takes them.
pub struct PendingFiles(Mutex<Vec<String>>);

/// The versions of changed files that have been noticed already; see [`file::check`].
#[derive(Default)]
pub struct KnownChanges(Mutex<HashMap<Uuid, file::Quick>>);

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OpenResult {
    Opened {
        session: Box<SessionView>,
        mixed_eol: bool,
        lossy: bool,
    },
    /// The user must confirm opening the file.
    Large {
        size: u64,
    },
    Binary,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SaveResult {
    Saved {
        session: Box<SessionView>,
        /// The revision of the contents that were saved; see `Workspace.ts`.
        revision: Option<u64>,
    },
    /// The file has been changed by another program.
    Changed,
    /// The file wasn't decoded exactly, so saving would damage it.
    Lossy,
    /// The encoding doesn't have these characters.
    Unmappable { characters: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reloaded {
    session: SessionView,
    mixed_eol: bool,
    lossy: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileState {
    id: Uuid,
    /// The size of the changed file; `None` if it has been deleted.
    changed_size: Option<u64>,
}

impl PendingFiles {
    /// Takes the files from the command line of this process.
    pub fn from_arguments() -> Self {
        let directory = std::env::current_dir().unwrap_or_default();
        Self(Mutex::new(paths(std::env::args_os(), &directory)))
    }

    /// Adds the files from the command line of another process.
    #[cfg(desktop)]
    pub fn add(&self, arguments: Vec<String>, directory: &str) {
        let arguments = arguments.into_iter().map(OsString::from);
        let mut pending = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        pending.extend(paths(arguments, Path::new(directory)));
    }
}

/// The first argument is the program. Those starting with a dash would be options.
fn paths(arguments: impl Iterator<Item = OsString>, directory: &Path) -> Vec<String> {
    arguments
        .skip(1)
        .filter_map(|argument| argument.into_string().ok())
        .filter(|argument| !argument.is_empty() && !argument.starts_with('-'))
        .filter_map(|argument| directory.join(argument).to_str().map(String::from))
        .collect()
}

#[tauri::command]
pub fn files_take_pending(pending: State<'_, PendingFiles>) -> Vec<String> {
    std::mem::take(&mut pending.0.lock().unwrap_or_else(PoisonError::into_inner))
}

/// Opens a file in a new tab, or activates the tab that has it.
#[tauri::command(async)]
pub fn file_open(
    path: String,
    language: String,
    confirmed: bool,
    sessions: State<'_, Sessions>,
) -> CommandResult<OpenResult> {
    let path = canonical(&path)?;
    let open = sessions.with(|store| {
        let tabs = store.view().tabs;
        let tab = tabs.iter().find(|tab| tab.path.as_deref() == Some(&path));
        tab.map(|tab| store.set_active(tab.id)).transpose()
    })?;
    if open.is_some() {
        return opened(&sessions, false, false);
    }

    let size = std::fs::metadata(&path).map_err(describe(&path))?.len();
    if size > TOO_LARGE {
        return Err(CommandError::translated(
            "fileTooLargeToOpen",
            [("path", path.clone())],
            format!("{path}: the file is too large to open"),
        ));
    }
    if size > LARGE && !confirmed {
        return Ok(OpenResult::Large { size });
    }
    let (bytes, stamp) = file::read(Path::new(&path)).map_err(describe(&path))?;
    let decoded = text::decode(&bytes, None);
    if decoded.binary && !confirmed {
        return Ok(OpenResult::Binary);
    }
    let version = file_version(path.clone(), stamp, &decoded);
    sessions.with(|store| store.add_file_tab(title(&path), language, version, &decoded.text))?;
    opened(&sessions, decoded.mixed_eol, decoded.lossy)
}

fn opened(sessions: &Sessions, mixed_eol: bool, lossy: bool) -> CommandResult<OpenResult> {
    Ok(OpenResult::Opened {
        session: Box::new(sessions.with(|store| Ok(store.view()))?),
        mixed_eol,
        lossy,
    })
}

/// Writes the contents of a tab into its file, or into another one if `path` is given.
///
/// The user interface must have sent the latest contents with `buffer_save` first. `overwrite`
/// allows replacing changes made by others, and `allow_lossy` saving a file that wasn't decoded
/// exactly.
#[tauri::command(async)]
pub fn file_save(
    id: Uuid,
    path: Option<String>,
    language: String,
    overwrite: bool,
    allow_lossy: bool,
    sessions: State<'_, Sessions>,
) -> CommandResult<SaveResult> {
    let (document, stored) =
        sessions.with(|store| Ok((store.document(id)?.clone(), store.stored_text(id)?)))?;
    if document.lossy && !allow_lossy {
        return Ok(SaveResult::Lossy);
    }
    let path = match path {
        Some(path) => path,
        None => {
            let path = document.path.ok_or("The tab doesn't have a file")?;
            if let Some(stamp) = document.stamp.filter(|_| !overwrite) {
                let check = file::check(Path::new(&path), &stamp, None);
                if matches!(check.map_err(describe(&path))?, Check::Changed(_)) {
                    return Ok(SaveResult::Changed);
                }
            }
            path
        }
    };
    let bytes = match text::encode(&stored.text, document.format) {
        Ok(bytes) => bytes,
        Err(Unmappable { characters }) => {
            return Ok(SaveResult::Unmappable {
                characters: characters.into_iter().collect(),
            })
        }
    };
    let stamp = file::write(Path::new(&path), &bytes).map_err(describe(&path))?;

    // The file exists now, so it can be found by its final name.
    let path = canonical(&path)?;
    let version = FileVersion {
        path: path.clone(),
        stamp,
        format: document.format,
        lossy: false,
    };
    let session = sessions
        .change(|store| store.file_saved(id, title(&path), language, version, stored.revision))?;
    Ok(SaveResult::Saved {
        session: Box::new(session),
        revision: stored.revision.map(|(_, revision)| revision),
    })
}

/// Replaces the contents of a tab with those of its file.
#[tauri::command(async)]
pub fn file_reload(
    id: Uuid,
    encoding: Option<Encoding>,
    sessions: State<'_, Sessions>,
) -> CommandResult<Reloaded> {
    let document = sessions.with(|store| store.document(id).cloned())?;
    let path = document.path.ok_or("The tab doesn't have a file")?;
    let (bytes, stamp) = file::read(Path::new(&path)).map_err(describe(&path))?;
    let decoded = match encoding {
        Some(encoding) => text::decode_as(&bytes, encoding),
        None => text::decode(&bytes, Some(document.format.encoding)),
    };
    let version = file_version(path, stamp, &decoded);
    let session = sessions.change(|store| store.file_reloaded(id, version, &decoded.text))?;
    Ok(Reloaded {
        session,
        mixed_eol: decoded.mixed_eol,
        lossy: decoded.lossy,
    })
}

/// The text of a file, for comparing it without opening it in a tab.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileText {
    text: String,
    encoding: Encoding,
    lossy: bool,
    binary: bool,
}

/// Reads a file for comparing. `encoding` is the one to prefer if the file doesn't tell its own,
/// e.g. the encoding of the file's tab.
#[tauri::command(async)]
pub fn file_read_text(path: String, encoding: Option<Encoding>) -> CommandResult<FileText> {
    let size = std::fs::metadata(&path).map_err(describe(&path))?.len();
    if size > LARGE {
        return Err(CommandError::translated(
            "fileTooLargeToCompare",
            [("path", path.clone())],
            format!("{path}: the file is too large to compare"),
        ));
    }
    let (bytes, _) = file::read(Path::new(&path)).map_err(describe(&path))?;
    let decoded = text::decode(&bytes, encoding);
    Ok(FileText {
        text: decoded.text,
        encoding: decoded.format.encoding,
        lossy: decoded.lossy,
        binary: decoded.binary,
    })
}

/// Keeps the contents of the tab although the file has changed or has been deleted.
#[tauri::command(async)]
pub fn file_keep(id: Uuid, sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    let path = sessions.with(|store| Ok(store.document(id)?.path.clone()))?;
    let path = path.ok_or("The tab doesn't have a file")?;
    let stamp = match file::read(Path::new(&path)) {
        Ok((_, stamp)) => Some(stamp),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(describe(&path)(error).into()),
    };
    sessions.change(|store| store.set_stamp(id, stamp, true))
}

/// Finds the tabs whose files have been changed or deleted by others.
#[tauri::command(async)]
pub fn files_check(
    sessions: State<'_, Sessions>,
    known: State<'_, KnownChanges>,
) -> CommandResult<Vec<FileState>> {
    let tabs = sessions.with(|store| Ok(store.view().tabs))?;
    let mut known = known.0.lock().unwrap_or_else(PoisonError::into_inner);
    let mut result = Vec::new();
    for tab in tabs {
        let (Some(path), Some(stamp)) = (tab.path, tab.stamp) else {
            continue;
        };
        // If the state can't be found out, e.g. because of a network problem, say nothing.
        match file::check(Path::new(&path), &stamp, known.get(&tab.id).copied()) {
            Ok(Check::Changed(quick)) => {
                known.insert(tab.id, quick);
                result.push(FileState {
                    id: tab.id,
                    changed_size: Some(quick.0),
                });
            }
            Ok(Check::Deleted) => result.push(FileState {
                id: tab.id,
                changed_size: None,
            }),
            Ok(Check::Touched(new)) => sessions.with(|store| {
                // The file may have been saved after it was checked, or the tab closed.
                let current = store.document(tab.id).ok().and_then(|tab| tab.stamp);
                if current == Some(stamp) {
                    store.set_stamp(tab.id, Some(new), false)?;
                }
                Ok(())
            })?,
            Ok(Check::Unchanged) | Err(_) => {}
        }
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn tab_set_format(
    id: Uuid,
    format: Format,
    sessions: State<'_, Sessions>,
) -> CommandResult<SessionView> {
    sessions.change(|store| store.set_format(id, format))
}

#[tauri::command(async)]
pub fn recent_clear(sessions: State<'_, Sessions>) -> CommandResult<SessionView> {
    sessions.change(|store| store.clear_recent())
}

fn file_version(path: String, stamp: Stamp, decoded: &Decoded) -> FileVersion {
    FileVersion {
        path,
        stamp,
        format: decoded.format,
        lossy: decoded.lossy,
    }
}

/// The same file always gets the same path, however it is given.
fn canonical(path: &str) -> CommandResult<String> {
    let canonical: PathBuf = dunce::canonicalize(path).map_err(describe(path))?;
    let canonical = canonical.into_os_string().into_string();
    canonical.map_err(|_| {
        CommandError::translated(
            "fileNameNotUnicode",
            [("path", path.to_string())],
            format!("{path}: the name isn't valid Unicode"),
        )
    })
}

fn title(path: &str) -> String {
    let name = Path::new(path).file_name().and_then(|name| name.to_str());
    name.unwrap_or(path).into()
}

fn describe(path: &str) -> impl FnOnce(std::io::Error) -> String + '_ {
    move |error| format!("{path}: {error}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_taken_from_the_command_line() {
        let directory = std::env::temp_dir();
        let absolute = directory.join("b.txt");
        let arguments = [
            "program",
            "a.txt",
            "",
            "--option",
            absolute.to_str().unwrap(),
        ];
        let found = paths(arguments.into_iter().map(OsString::from), &directory);
        let expected = [directory.join("a.txt"), absolute.clone()];
        assert_eq!(
            found,
            expected.map(|path| path.to_str().unwrap().to_string())
        );
    }
}
