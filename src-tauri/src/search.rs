//! Commands for finding and replacing in tabs and files. The engine is in the `notepad_search` crate.
//!
//! The contents of a tab are read from its buffer, so the user interface must save them with
//! `buffer_save` first. Replacing in tabs returns edits for the editor, so that they can be undone.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use notepad_documents::backup::{self, Backup, Skipped};
use notepad_documents::{file, text as documents};
use notepad_search::text::{offsets, positions, preview, replace};
use notepad_search::{
    folder, normalize, Error, Folder, Found, Position, Preview, Query, Replacement, Searcher,
};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::files::TOO_LARGE;
use crate::session::{data_dir, CommandResult, Sessions};

/// The most matches in a list of results.
const LISTED: usize = 20_000;
const BATCH_FILES: usize = 50;
const BATCH_TIME: Duration = Duration::from_millis(100);
const REPORTED_ERRORS: usize = 100;

/// The running searches. A new one stops the previous one of the same kind.
#[derive(Default)]
pub struct Searches {
    tab: Mutex<Arc<AtomicBool>>,
    list: Mutex<Arc<AtomicBool>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchKind {
    Tab,
    List,
}

#[derive(Serialize)]
pub struct TabMatch {
    #[serde(flatten)]
    position: Position,
    replacement: Option<String>,
}

#[derive(Serialize)]
pub struct TabMatches {
    matches: Vec<TabMatch>,
    truncated: bool,
}

#[derive(Serialize)]
pub struct ListedMatch {
    #[serde(flatten)]
    position: Position,
    #[serde(flatten)]
    preview: Preview,
    replacement: Option<String>,
}

#[derive(Serialize)]
pub struct FileResult {
    path: Option<String>,
    tab: Option<Uuid>,
    title: String,
    /// Identifies the searched contents. A string, because JavaScript can't handle 64-bit numbers.
    hash: String,
    matches: Vec<ListedMatch>,
}

#[derive(Clone, Serialize)]
pub struct Batch {
    files: Vec<Arc<FileResult>>,
    searched: usize,
}

#[derive(Serialize)]
pub struct Summary {
    searched: usize,
    truncated: bool,
    cancelled: bool,
    /// The first problems with reading files.
    errors: Vec<String>,
}

/// The matches to replace in a file.
#[derive(Deserialize)]
pub struct FileReplacement {
    path: PathBuf,
    hash: String,
    /// The numbers of the matches in the search result.
    selected: HashSet<usize>,
}

#[derive(Serialize)]
pub struct ReplaceSummary {
    files: usize,
    matches: usize,
    skipped: Vec<SkippedFile>,
}

#[derive(Serialize)]
pub struct SkippedFile {
    path: PathBuf,
    reason: Reason,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Reason {
    /// The file isn't the same as when it was searched.
    Changed,
    /// The file has been opened after the search, so its tab may have newer contents.
    Opened,
    /// The file can't be decoded exactly, so writing it would damage it.
    Lossy,
    /// The encoding of the file doesn't have these characters.
    Unmappable {
        characters: String,
    },
    Error {
        message: String,
    },
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Stops the previous search and returns the flag that stops the new one.
fn begin(running: &Mutex<Arc<AtomicBool>>) -> Arc<AtomicBool> {
    let mut running = lock(running);
    running.store(true, Ordering::Relaxed);
    *running = Arc::default();
    running.clone()
}

/// Identifies the contents of a tab. The line endings are ignored, because the editor changes them.
fn text_hash(normalized: &str) -> String {
    file::hash(normalized.as_bytes()).to_string()
}

fn describe(error: Error) -> String {
    error.to_string()
}

fn tab_text(sessions: &Sessions, id: Uuid) -> CommandResult<String> {
    let text = sessions.with(|store| Ok(store.stored_text(id)?.text))?;
    Ok(normalize(&text).into_owned())
}

/// Searches a tab, or only a part of it. The part is searched as if there was nothing else.
fn find_in_tab(
    text: &str,
    searcher: &Searcher,
    replacement: Option<&Replacement>,
    within: Option<Position>,
    limit: usize,
    cancel: &AtomicBool,
) -> CommandResult<(Vec<Found>, bool)> {
    let part = within.map_or(0..text.len(), |within| offsets(text, &within));
    let (mut found, truncated) = searcher
        .find(&text[part.clone()], replacement, limit, cancel)
        .map_err(describe)?;
    for found in &mut found {
        found.range = found.range.start + part.start..found.range.end + part.start;
    }
    Ok((found, truncated))
}

fn with_positions(text: &str, found: Vec<Found>) -> Vec<TabMatch> {
    let positions = positions(text, &found);
    let matches = found.into_iter().zip(positions);
    matches
        .map(|(found, position)| TabMatch {
            position,
            replacement: found.replacement,
        })
        .collect()
}

/// Finds the matches in one tab.
#[tauri::command(async)]
pub fn search_tab(
    id: Uuid,
    query: Query,
    replacement: Option<String>,
    within: Option<Position>,
    limit: usize,
    sessions: State<'_, Sessions>,
    searches: State<'_, Searches>,
) -> CommandResult<TabMatches> {
    let cancel = begin(&searches.tab);
    let searcher = Searcher::new(&query).map_err(describe)?;
    let replacement = replacement.map(|text| searcher.replacement(&text));
    let text = tab_text(&sessions, id)?;
    let found = find_in_tab(
        &text,
        &searcher,
        replacement.as_ref(),
        within,
        limit,
        &cancel,
    );
    let (found, truncated) = found?;
    Ok(TabMatches {
        matches: with_positions(&text, found),
        truncated,
    })
}

/// Returns the edits that replace the matches in a tab, or `None` if its text isn't the one that was
/// searched. Without `selected` and `hash`, all matches in the current text are replaced.
#[tauri::command(async)]
pub fn replace_in_tab(
    id: Uuid,
    hash: Option<String>,
    selected: Option<HashSet<usize>>,
    query: Query,
    replacement: String,
    within: Option<Position>,
    sessions: State<'_, Sessions>,
) -> CommandResult<Option<Vec<TabMatch>>> {
    let searcher = Searcher::new(&query).map_err(describe)?;
    let replacement = searcher.replacement(&replacement);
    let text = tab_text(&sessions, id)?;
    if hash.is_some_and(|hash| hash != text_hash(&text)) {
        return Ok(None);
    }
    let never = AtomicBool::new(false);
    let found = find_in_tab(
        &text,
        &searcher,
        Some(&replacement),
        within,
        usize::MAX,
        &never,
    );
    let mut found = found?.0;
    if let Some(selected) = selected {
        keep_selected(&mut found, &selected);
    }
    Ok(Some(with_positions(&text, found)))
}

fn keep_selected(found: &mut Vec<Found>, selected: &HashSet<usize>) {
    let mut number = 0;
    found.retain(|_| {
        number += 1;
        selected.contains(&(number - 1))
    });
}

/// Collects the results from several threads and sends them in batches.
struct Results<'a> {
    searcher: &'a Searcher,
    replacement: Option<Replacement>,
    channel: Channel<Batch>,
    cancel: &'a AtomicBool,
    /// The list is full.
    truncated: AtomicBool,
    matches: AtomicUsize,
    searched: AtomicUsize,
    pending: Mutex<(Vec<Arc<FileResult>>, Instant)>,
    errors: Mutex<Vec<String>>,
}

impl Results<'_> {
    fn error(&self, message: String) {
        let mut errors = lock(&self.errors);
        if errors.len() < REPORTED_ERRORS {
            errors.push(message);
        }
    }

    /// `contents` are what identifies the searched version: the text of a tab or the bytes of a file.
    fn search(&self, text: &str, hash: String, path: Option<&str>, tab: Option<Uuid>, title: &str) {
        self.searched.fetch_add(1, Ordering::Relaxed);
        let room = LISTED.saturating_sub(self.matches.load(Ordering::Relaxed));
        let found = self
            .searcher
            .find(text, self.replacement.as_ref(), room, self.cancel);
        let (found, truncated) = match found {
            Ok(found) => found,
            Err(Error::Cancelled) => return,
            Err(error) => return self.error(format!("{title}: {error}")),
        };
        if truncated {
            self.truncated.store(true, Ordering::Relaxed);
            // Stops the threads that are going through the folder.
            self.cancel.store(true, Ordering::Relaxed);
        }
        self.matches.fetch_add(found.len(), Ordering::Relaxed);
        let file = (!found.is_empty()).then(|| {
            let positions = positions(text, &found);
            let matches = found.into_iter().zip(positions);
            let listed = matches.map(|(found, position)| ListedMatch {
                position,
                preview: preview(text, &found.range),
                replacement: found.replacement.map(|replacement| {
                    let shown: String = replacement.chars().take(200).collect();
                    shown.replace('\n', "⏎")
                }),
            });
            Arc::new(FileResult {
                path: path.map(String::from),
                tab,
                title: title.into(),
                hash,
                matches: listed.collect(),
            })
        });
        let mut pending = lock(&self.pending);
        pending.0.extend(file);
        if pending.0.len() >= BATCH_FILES || pending.1.elapsed() >= BATCH_TIME {
            self.send(&mut pending);
        }
    }

    fn send(&self, pending: &mut (Vec<Arc<FileResult>>, Instant)) {
        let batch = Batch {
            files: std::mem::take(&mut pending.0),
            searched: self.searched.load(Ordering::Relaxed),
        };
        // This fails only if the window has been closed.
        let _ = self.channel.send(batch);
        pending.1 = Instant::now();
    }
}

/// Searches all tabs, a folder, or both. The results come through the channel in batches.
///
/// If a file in the folder is open, the text in its tab is searched instead of the file.
#[tauri::command(async)]
pub fn search_list(
    tabs: bool,
    folder: Option<Folder>,
    query: Query,
    replacement: Option<String>,
    results: Channel<Batch>,
    sessions: State<'_, Sessions>,
    searches: State<'_, Searches>,
) -> CommandResult<Summary> {
    let cancel = begin(&searches.list);
    let searcher = Searcher::new(&query).map_err(describe)?;
    let results = Results {
        replacement: replacement.map(|text| searcher.replacement(&text)),
        searcher: &searcher,
        channel: results,
        cancel: &cancel,
        truncated: AtomicBool::new(false),
        matches: AtomicUsize::new(0),
        searched: AtomicUsize::new(0),
        pending: Mutex::new((Vec::new(), Instant::now())),
        errors: Mutex::default(),
    };

    let open = sessions.with(|store| Ok(store.view().tabs))?;
    let search_tab = |tab: &notepad_storage::Document| match tab_text(&sessions, tab.id) {
        Ok(text) => {
            let hash = text_hash(&text);
            results.search(&text, hash, tab.path.as_deref(), Some(tab.id), &tab.title);
        }
        Err(error) => results.error(format!("{}: {error}", tab.title)),
    };
    if tabs {
        for tab in &open {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            search_tab(tab);
        }
    }

    if let Some(mut folder) = folder.filter(|_| !cancel.load(Ordering::Relaxed)) {
        // The paths of the tabs are canonical too, so they can be compared.
        folder.path = dunce::canonicalize(&folder.path)
            .map_err(|error| format!("{}: {error}", folder.path.display()))?;
        folder.max_size = folder.max_size.min(TOO_LARGE);
        let open: HashMap<&Path, _> = open
            .iter()
            .filter_map(|tab| Some((Path::new(tab.path.as_deref()?), tab)))
            .collect();
        let visit = |path: &Path| match open.get(path) {
            Some(_) if tabs => {}
            Some(tab) => search_tab(tab),
            None => search_file(&results, path),
        };
        match folder::walk(&folder, &cancel, visit, |error| results.error(error)) {
            Ok(()) | Err(Error::Cancelled) => {}
            Err(error) => return Err(describe(error).into()),
        }
    }

    results.send(&mut lock(&results.pending));
    let truncated = results.truncated.load(Ordering::Relaxed);
    let errors = std::mem::take(&mut *lock(&results.errors));
    Ok(Summary {
        searched: results.searched.load(Ordering::Relaxed),
        truncated,
        cancelled: cancel.load(Ordering::Relaxed) && !truncated,
        errors,
    })
}

fn search_file(results: &Results<'_>, path: &Path) {
    let name = path.to_string_lossy();
    let (bytes, stamp) = match file::read(path) {
        Ok(contents) => contents,
        Err(error) => return results.error(format!("{name}: {error}")),
    };
    if documents::looks_binary(&bytes) {
        return;
    }
    let decoded = documents::decode(&bytes, None);
    if !decoded.binary {
        let text = normalize(&decoded.text);
        results.search(&text, stamp.hash.to_string(), Some(&name), None, &name);
    }
}

#[tauri::command]
pub fn search_cancel(kind: SearchKind, searches: State<'_, Searches>) {
    begin(match kind {
        SearchKind::Tab => &searches.tab,
        SearchKind::List => &searches.list,
    });
}

/// Replaces the selected matches in files that aren't open. The old contents are kept for
/// [`replace_revert`].
#[tauri::command(async)]
pub fn replace_in_files(
    files: Vec<FileReplacement>,
    query: Query,
    replacement: String,
    app: AppHandle,
    sessions: State<'_, Sessions>,
) -> CommandResult<ReplaceSummary> {
    let open = sessions.with(|store| Ok(store.view().tabs))?;
    let is_open = |path: &Path| {
        let mut paths = open.iter().filter_map(|tab| tab.path.as_deref());
        paths.any(|open| Path::new(open) == path)
    };
    let searcher = Searcher::new(&query).map_err(describe)?;
    let replacement = searcher.replacement(&replacement);
    let mut backup = Backup::create(&backups(&app)?).map_err(|error| error.to_string())?;
    let mut summary = ReplaceSummary {
        files: 0,
        matches: 0,
        skipped: Vec::new(),
    };
    for file in files {
        let result = if is_open(&file.path) {
            Err(Reason::Opened)
        } else {
            replace_in_file(&file, &searcher, &replacement, &mut backup)
        };
        match result {
            Ok(matches) => {
                summary.files += 1;
                summary.matches += matches;
            }
            Err(reason) => summary.skipped.push(SkippedFile {
                path: file.path,
                reason,
            }),
        }
    }
    backup.finish();
    Ok(summary)
}

fn replace_in_file(
    target: &FileReplacement,
    searcher: &Searcher,
    replacement: &Replacement,
    backup: &mut Backup,
) -> Result<usize, Reason> {
    let error = |message: String| Reason::Error { message };
    let (bytes, stamp) = file::read(&target.path).map_err(|problem| error(problem.to_string()))?;
    if stamp.hash.to_string() != target.hash {
        return Err(Reason::Changed);
    }
    let decoded = documents::decode(&bytes, None);
    if decoded.lossy {
        return Err(Reason::Lossy);
    }
    let normalized = normalize(&decoded.text);
    let never = AtomicBool::new(false);
    let found = searcher.find(&normalized, Some(replacement), usize::MAX, &never);
    let (mut found, _) = found.map_err(|problem| error(problem.to_string()))?;
    keep_selected(&mut found, &target.selected);
    let text = replace(&decoded.text, &found, decoded.format.eol.as_str());
    let new = documents::encode_exactly(&text, decoded.format).map_err(|unmappable| {
        Reason::Unmappable {
            characters: unmappable.characters.into_iter().collect(),
        }
    })?;
    let written = backup.write(&target.path, &bytes, &new);
    written.map_err(|problem| error(problem.to_string()))?;
    Ok(found.len())
}

#[tauri::command(async)]
pub fn replace_can_revert(app: AppHandle) -> CommandResult<bool> {
    Ok(backup::can_revert(&backups(&app)?))
}

/// Restores the files changed by the latest [`replace_in_files`].
#[tauri::command(async)]
pub fn replace_revert(app: AppHandle) -> CommandResult<ReplaceSummary> {
    let reverted = backup::revert_last(&backups(&app)?).map_err(|error| error.to_string())?;
    let skipped = reverted.skipped.into_iter().map(|(path, reason)| {
        let reason = match reason {
            Skipped::Changed => Reason::Changed,
            Skipped::Error(message) => Reason::Error { message },
        };
        SkippedFile { path, reason }
    });
    Ok(ReplaceSummary {
        files: reverted.files,
        matches: 0,
        skipped: skipped.collect(),
    })
}

/// The earlier searches and options. Only the user interface knows the format.
#[tauri::command(async)]
pub fn search_history_load(app: AppHandle) -> CommandResult<serde_json::Value> {
    // Nothing important is lost if the file can't be read.
    let bytes = std::fs::read(history(&app)?).unwrap_or_default();
    Ok(serde_json::from_slice(&bytes).unwrap_or_default())
}

#[tauri::command(async)]
pub fn search_history_save(history: serde_json::Value, app: AppHandle) -> CommandResult<()> {
    let bytes = history.to_string().into_bytes();
    notepad_storage::write_atomic(&self::history(&app)?, &bytes)
        .map_err(|error| error.to_string().into())
}

fn history(app: &AppHandle) -> CommandResult<PathBuf> {
    Ok(data_dir(app)?.join("search.json"))
}

fn backups(app: &AppHandle) -> CommandResult<PathBuf> {
    Ok(data_dir(app)?.join("replaced"))
}
