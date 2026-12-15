//! Imports the data of the old ScriptNotepad: the sessions with their tabs and closed tabs, the
//! recent files, the search history, the code snippets and some settings.
//!
//! The old database is opened read-only and never changed. Everything is written through
//! `notepad_storage`, which refuses while the new program is running.

use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{Local, NaiveDateTime, TimeZone};
use notepad_documents::file::{self, Stamp};
use notepad_documents::text::{self, Encoding, Format};
use notepad_storage::{Document, ImportedSession, ImportedTab, Store};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Map, Value};

pub const DATABASE: &str = "ScriptNotepadEntityCore.sqlite";
pub const SETTINGS: &str = "ScriptNotepad.xml";
/// Written after a successful import, so that it isn't repeated by accident.
pub const MARKER: &str = "imported.json";
/// The same limits as in the new program.
const CLOSED_TABS: usize = 100;
const HISTORY_LENGTH: usize = 30;

pub struct Options {
    /// The folder of the old program, with the database and the settings.
    pub old: PathBuf,
    /// The data folder of the new program.
    pub data: PathBuf,
    /// The settings file of the new program.
    pub config: PathBuf,
    /// Only reads and reports.
    pub dry_run: bool,
    /// Imports even if it has been done before.
    pub again: bool,
}

/// What was read and imported, for the user.
#[derive(Default)]
pub struct Report {
    pub lines: Vec<String>,
    /// Things that couldn't be converted exactly.
    pub problems: Vec<String>,
    pub not_imported: Vec<String>,
}

impl fmt::Display for Report {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for line in &self.lines {
            writeln!(f, "{line}")?;
        }
        if !self.not_imported.is_empty() {
            writeln!(f, "\nNot imported:")?;
            for line in &self.not_imported {
                writeln!(f, "  - {line}")?;
            }
        }
        if !self.problems.is_empty() {
            writeln!(f, "\nProblems:")?;
            for line in &self.problems {
                writeln!(f, "  - {line}")?;
            }
        }
        Ok(())
    }
}

type Result<T> = std::result::Result<T, String>;

fn describe(path: &Path) -> impl Fn(&dyn fmt::Display) -> String + '_ {
    move |error| format!("{}: {error}", path.display())
}

// ----- The old data -----

struct OldTab {
    title: String,
    path: Option<String>,
    encoding: String,
    lexer: i64,
    contents: Option<Vec<u8>>,
    /// The file that has the contents, if the old program kept them outside the database.
    contents_file: Option<String>,
    order: i64,
    active: bool,
    history: bool,
    caret: i64,
    file_modified: String,
    database_modified: String,
}

struct OldSession {
    id: i64,
    name: String,
    tabs: Vec<OldTab>,
    recent: Vec<String>,
}

struct OldData {
    sessions: Vec<OldSession>,
    /// The latest first; `true` for replacements.
    history: Vec<(String, bool)>,
    /// The folders and file filters used in searching, the latest first.
    folders: Vec<String>,
    filters: Vec<String>,
    other_texts: usize,
    /// Name, contents, and whether the script handles lines.
    snippets: Vec<(String, String, bool)>,
    plugins: i64,
}

fn read_database(path: &Path) -> Result<OldData> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let error = describe(path);
    let connection = Connection::open_with_flags(path, flags).map_err(|e| error(&e))?;
    let query = |sql: &str| connection.prepare(sql).map_err(|e| error(&e));

    let mut sessions = Vec::new();
    let mut statement = query("SELECT Id, SessionName FROM FileSessions ORDER BY Id")?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
    });
    for row in rows.map_err(|e| error(&e))? {
        let (id, name) = row.map_err(|e| error(&e))?;
        let name = name.filter(|name| !name.trim().is_empty());
        sessions.push(OldSession {
            id,
            name: name.unwrap_or_else(|| "Default".into()),
            tabs: Vec::new(),
            recent: Vec::new(),
        });
    }

    let mut statement = query(
        "SELECT SessionId, FileName, FileNameFull, ExistsInFileSystem, FilePath, EncodingAsString,
            LexerType, FileContents, UseFileSystemOnContents, TemporaryFileSaveName, VisibilityOrder,
            IsActive, IsHistory, CurrentCaretPosition, FileSystemModified, DatabaseModified
        FROM FileSaves ORDER BY VisibilityOrder, Id",
    )?;
    let rows = statement.query_map([], |row| {
        let full: String = row.get(2)?;
        let folder: Option<String> = row.get(4)?;
        let exists: bool = row.get(3)?;
        // Tabs that were never saved have no folder.
        let has_file = exists || folder.is_some_and(|folder| !folder.is_empty());
        let on_disk: Option<bool> = row.get(8)?;
        Ok((
            row.get::<_, i64>(0)?,
            OldTab {
                title: row.get(1)?,
                path: has_file.then_some(full),
                encoding: row.get(5)?,
                lexer: row.get(6)?,
                contents: row.get(7)?,
                contents_file: if on_disk == Some(true) {
                    row.get(9)?
                } else {
                    None
                },
                order: row.get(10)?,
                active: row.get(11)?,
                history: row.get(12)?,
                caret: row.get(13)?,
                file_modified: row.get(14)?,
                database_modified: row.get(15)?,
            },
        ))
    });
    for row in rows.map_err(|e| error(&e))? {
        let (session, tab) = row.map_err(|e| error(&e))?;
        if let Some(session) = sessions.iter_mut().find(|s| s.id == session) {
            session.tabs.push(tab);
        }
    }

    let mut statement = query(
        "SELECT SessionId, FileNameFull FROM RecentFiles ORDER BY ClosedDateTime DESC, Id DESC",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    });
    for row in rows.map_err(|e| error(&e))? {
        let (session, path) = row.map_err(|e| error(&e))?;
        if let Some(session) = sessions.iter_mut().find(|s| s.id == session) {
            if !session.recent.contains(&path) {
                session.recent.push(path);
            }
        }
    }

    let mut statement = query(
        "SELECT SearchOrReplaceText, SearchAndReplaceType FROM SearchAndReplaceHistories
        ORDER BY Added DESC, Id DESC",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? == 1))
    });
    let history = rows
        .map_err(|e| error(&e))?
        .collect::<rusqlite::Result<_>>();
    let history = history.map_err(|e| error(&e))?;

    let (mut folders, mut filters, mut other_texts) = (Vec::new(), Vec::new(), 0);
    let mut statement = query(
        "SELECT TextValue, TextType FROM MiscellaneousTextEntries ORDER BY Added DESC, Id DESC",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    });
    for row in rows.map_err(|e| error(&e))? {
        match row.map_err(|e| error(&e))? {
            (text, 0) => folders.push(text),
            (text, 1) => filters.push(text),
            _ => other_texts += 1,
        }
    }

    let mut statement = query(
        "SELECT ScriptName, ScriptContents, ScriptTextManipulationType FROM CodeSnippets ORDER BY Id",
    )?;
    let rows = statement.query_map([], |row| {
        let contents: Option<String> = row.get(1)?;
        Ok((
            row.get(0)?,
            contents.unwrap_or_default(),
            row.get::<_, i64>(2)? == 1,
        ))
    });
    let snippets = rows
        .map_err(|e| error(&e))?
        .collect::<rusqlite::Result<_>>();
    let snippets = snippets.map_err(|e| error(&e))?;

    let plugins = connection.query_row("SELECT COUNT(*) FROM Plugins", [], |row| {
        row.get::<_, i64>(0)
    });
    Ok(OldData {
        sessions,
        history,
        folders,
        filters,
        other_texts,
        snippets,
        plugins: plugins.map_err(|e| error(&e))?,
    })
}

// ----- Converting -----

/// The editor language for the lexer of the old program, or by the file extension.
fn language(lexer: i64, path: Option<&str>) -> String {
    const LEXERS: [&str; 22] = [
        "",
        "csharp",
        "cpp",
        "xml",
        "plaintext",
        "plaintext",
        "sql",
        "bat",
        "pascal",
        "php",
        "html",
        "powershell",
        "ini",
        "python",
        "yaml",
        "java",
        "javascript",
        "css",
        "pascal",
        "vb",
        "json",
        "plaintext",
    ];
    let known = usize::try_from(lexer)
        .ok()
        .and_then(|lexer| LEXERS.get(lexer));
    if let Some(language) = known.filter(|language| !language.is_empty()) {
        return (*language).into();
    }
    let extension = path
        .and_then(|path| Path::new(path).extension())
        .map(|extension| extension.to_string_lossy().to_lowercase());
    let language = match extension.as_deref() {
        Some("cs" | "csx") => "csharp",
        Some("c" | "cpp" | "h" | "hpp") => "cpp",
        Some("xml" | "xaml" | "csproj" | "config") => "xml",
        Some("sql") => "sql",
        Some("bat" | "cmd") => "bat",
        Some("pas") => "pascal",
        Some("php") => "php",
        Some("html" | "htm") => "html",
        Some("ps1" | "psm1" | "psd1") => "powershell",
        Some("ini") => "ini",
        Some("py") => "python",
        Some("yaml" | "yml") => "yaml",
        Some("java") => "java",
        Some("js" | "mjs") => "javascript",
        Some("ts") => "typescript",
        Some("css") => "css",
        Some("vb") => "vb",
        Some("json") => "json",
        Some("md") => "markdown",
        _ => "plaintext",
    };
    language.into()
}

/// Parses an encoding as the old program stored it, e.g. `utf-8;65001;True;False;False`.
fn encoding(stored: &str) -> Option<Encoding> {
    let name = stored.split(';').next().unwrap_or_default();
    Encoding::try_from(name.to_string()).ok()
}

/// A time stored by the old program, in milliseconds since the Unix epoch. The old program stored
/// local times, and the first possible time when there was none.
fn time(stored: &str) -> Option<u64> {
    let formats = ["%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S%.f"];
    let time = formats
        .iter()
        .find_map(|format| NaiveDateTime::parse_from_str(stored, format).ok())?;
    let time = Local.from_local_datetime(&time).earliest()?;
    u64::try_from(time.timestamp_millis())
        .ok()
        .filter(|millis| *millis > 0)
}

/// The view state of the editor with the cursor at a UTF-8 byte offset, as Scintilla counted it.
fn view_state(text: &str, caret: i64) -> Value {
    let caret = usize::try_from(caret).unwrap_or(0);
    if caret == 0 || caret > text.len() || !text.is_char_boundary(caret) {
        return Value::Null;
    }
    let before = &text[..caret];
    let line_start = before.rfind(['\n', '\r']).map_or(0, |at| at + 1);
    let line = before.replace("\r\n", "\n").matches(['\n', '\r']).count() + 1;
    let column = before[line_start..].encode_utf16().count() + 1;
    let position = json!({ "lineNumber": line, "column": column });
    json!({
        "cursorState": [{ "inSelectionMode": false, "selectionStart": position, "position": position }],
        "viewState": {
            "scrollLeft": 0,
            "firstPosition": { "lineNumber": line.saturating_sub(10).max(1), "column": 1 },
            "firstPositionDeltaTop": 0
        },
        "contributionsState": {}
    })
}

fn convert_tab(tab: &OldTab, report: &mut Report) -> ImportedTab {
    let name = if tab.title.is_empty() {
        "(no name)"
    } else {
        &tab.title
    };
    let bytes = match &tab.contents_file {
        Some(path) => fs::read(path).unwrap_or_else(|error| {
            report.problems.push(format!(
                "{name}: the contents in {path} can't be read: {error}"
            ));
            Vec::new()
        }),
        None => tab.contents.clone().unwrap_or_default(),
    };
    let stored = encoding(&tab.encoding);
    let mut decoded = match stored {
        Some(encoding) => text::decode_as(&bytes, encoding),
        None => {
            report.problems.push(format!(
                "{name}: the encoding {} isn't supported, so it was detected",
                tab.encoding
            ));
            text::decode(&bytes, None)
        }
    };
    if decoded.lossy && stored.is_some() {
        let detected = text::decode(&bytes, stored);
        if !detected.lossy {
            decoded = detected;
        }
    }
    if decoded.lossy {
        report.problems.push(format!(
            "{name}: some bytes aren't valid in {}",
            decoded.format.encoding.name()
        ));
    }

    let mut document = Document::new(tab.title.clone());
    document.language = language(tab.lexer, tab.path.as_deref());
    document.view_state = view_state(&decoded.text, tab.caret);
    document.format = Format {
        // A new text gets no byte order mark, as in the new program.
        bom: decoded.format.bom && decoded.format.encoding != Encoding::UTF8,
        ..decoded.format
    };
    if let Some(path) = &tab.path {
        document.path = Some(path.clone());
        document.modified = true;
        // An old stamp makes the program ask which version to keep, as the old one did.
        let modified = time(&tab.file_modified).unwrap_or(0) * 1_000_000;
        document.stamp = Some(Stamp {
            size: bytes.len() as u64,
            modified,
            hash: file::hash(&bytes),
        });
        if let Ok((file_bytes, stamp)) = file::read(Path::new(path)) {
            let in_file = text::decode_as(&file_bytes, decoded.format.encoding);
            if in_file.text == decoded.text {
                document.modified = false;
                document.stamp = Some(stamp);
                document.format = in_file.format;
                document.lossy = in_file.lossy;
            } else {
                document.format.bom = in_file.format.bom;
            }
        }
    }
    ImportedTab {
        document,
        text: decoded.text,
    }
}

fn convert_session(session: &OldSession, name: String, report: &mut Report) -> ImportedSession {
    let (mut open, mut closed): (Vec<_>, Vec<_>) =
        session.tabs.iter().partition(|tab| !tab.history);
    open.sort_by_key(|tab| tab.order);
    closed.sort_by_key(|tab| std::cmp::Reverse(time(&tab.database_modified).unwrap_or(0)));
    let active = open.iter().position(|tab| tab.active);
    let tabs: Vec<_> = open.iter().map(|tab| convert_tab(tab, report)).collect();
    let closed: Vec<_> = closed
        .iter()
        .map(|tab| {
            (
                convert_tab(tab, report),
                time(&tab.database_modified).unwrap_or(0),
            )
        })
        .collect();
    let empty = closed.iter().filter(|(tab, _)| tab.text.is_empty()).count();
    let kept = (closed.len() - empty).min(CLOSED_TABS);
    let files = tabs
        .iter()
        .filter(|tab| tab.document.path.is_some())
        .count();
    let changed = tabs
        .iter()
        .filter(|tab| tab.document.modified && tab.document.path.is_some())
        .count();
    report.lines.push(format!(
        "Session \"{}\" as \"{name}\": {} tabs ({files} with a file, {changed} of them different from the file), \
        {kept} of {} closed tabs, {} recent files",
        session.name,
        tabs.len(),
        closed.len(),
        session.recent.len().min(30),
    ));
    if empty > 0 {
        report
            .not_imported
            .push(format!("{empty} empty closed tabs in \"{}\"", session.name));
    }
    ImportedSession {
        name,
        tabs,
        active,
        closed,
        recent: session.recent.clone(),
    }
}

/// The search history of the new program, with the old entries after the existing ones.
fn merge_history(existing: Option<Value>, old: &OldData) -> (Value, usize) {
    let mut history = match existing {
        Some(Value::Object(object)) => object,
        _ => Map::new(),
    };
    let mut added = 0;
    let searches = old
        .history
        .iter()
        .filter(|(_, replace)| !replace)
        .map(|(text, _)| text);
    let replacements = old
        .history
        .iter()
        .filter(|(_, replace)| *replace)
        .map(|(text, _)| text);
    let lists: [(&str, Vec<&String>); 4] = [
        ("searches", searches.collect()),
        ("replacements", replacements.collect()),
        ("folders", old.folders.iter().collect()),
        ("filters", old.filters.iter().collect()),
    ];
    for (key, old) in lists {
        let mut list: Vec<Value> = match history.remove(key) {
            Some(Value::Array(list)) => list,
            _ => Vec::new(),
        };
        let mut seen: HashSet<String> = list
            .iter()
            .filter_map(|v| v.as_str().map(String::from))
            .collect();
        for text in old {
            if list.len() < HISTORY_LENGTH && !text.is_empty() && seen.insert(text.clone()) {
                list.push(Value::String(text.clone()));
                added += 1;
            }
        }
        history.insert(key.into(), Value::Array(list));
    }
    (Value::Object(history), added)
}

/// A file name that works on every system.
fn file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() {
        "snippet".into()
    } else {
        cleaned
    }
}

fn write_snippets(
    folder: &Path,
    snippets: &[(String, String, bool)],
    report: &mut Report,
) -> Result<()> {
    fs::create_dir_all(folder).map_err(|e| describe(folder)(&e))?;
    for (name, contents, lines) in snippets {
        let base = file_name(name);
        let mut number = 1;
        let path = loop {
            let stem = if number == 1 {
                base.clone()
            } else {
                format!("{base} ({number})")
            };
            let path = folder.join(format!("{stem}.csx"));
            match fs::read_to_string(&path) {
                // The same script was imported earlier.
                Ok(existing) if existing == *contents => break None,
                Ok(_) => number += 1,
                Err(_) => break Some(path),
            }
        };
        let Some(path) = path else { continue };
        let manifest = json!({
            "name": name,
            "language": "csharp",
            "input": if *lines { "lines" } else { "text" },
        });
        let manifest_path = path.with_extension("json");
        let write = |path: &Path, bytes: &[u8]| {
            notepad_storage::write_atomic(path, bytes).map_err(|e| describe(path)(&e))
        };
        write(&path, contents.as_bytes())?;
        write(&manifest_path, format!("{manifest:#}\n").as_bytes())?;
    }
    report.lines.push(format!(
        "{} code snippets in {}",
        snippets.len(),
        folder.display()
    ));
    Ok(())
}

// ----- Settings -----

/// The settings of the old program that the new one has, as changes to its settings file.
fn convert_settings(
    path: &Path,
    report: &mut Report,
) -> Result<(Map<String, Value>, Option<String>)> {
    let xml = match fs::read_to_string(path) {
        Ok(xml) => xml,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            report
                .not_imported
                .push(format!("settings: {} doesn't exist", path.display()));
            return Ok((Map::new(), None));
        }
        Err(error) => return Err(describe(path)(&error)),
    };
    let document = roxmltree::Document::parse(xml.trim_start_matches('\u{feff}'))
        .map_err(|e| describe(path)(&e))?;
    let get = |name: &str| {
        document
            .descendants()
            .filter(|node| node.has_tag_name("setting"))
            .find_map(|node| node.attribute(name))
    };
    let mut changes = Map::new();
    if let Some(font) = get("EditorFontName").filter(|font| !font.is_empty()) {
        changes.insert("font_family".into(), json!(font));
    }
    // Points to pixels.
    if let Some(size) =
        get("EditorFontSize").and_then(|size| size.replace(',', ".").parse::<f64>().ok())
    {
        changes.insert(
            "font_size".into(),
            json!((size * 96.0 / 72.0).round() as u32),
        );
    }
    if let Some(width) = get("EditorTabWidth").and_then(|width| width.parse::<u32>().ok()) {
        changes.insert("tab_size".into(), json!(width));
    }
    if let Some(tabs) = get("EditorUseTabs") {
        changes.insert(
            "insert_spaces".into(),
            json!(!tabs.eq_ignore_ascii_case("true")),
        );
    }
    match get("CultureName").map(|culture| culture.to_lowercase()) {
        Some(culture) if culture.starts_with("fi") => {
            changes.insert("locale".into(), json!("fi"));
        }
        Some(culture) if culture.starts_with("en") => {
            changes.insert("locale".into(), json!("en"));
        }
        Some(culture) => report.not_imported.push(format!(
            "the language {culture}, which the new program doesn't have"
        )),
        None => {}
    }
    let shown: Vec<String> = changes
        .iter()
        .map(|(key, value)| format!("{key} = {value}"))
        .collect();
    report.lines.push(format!("Settings: {}", shown.join(", ")));
    report.not_imported.push(
        "other settings: colours, spell checking, URL highlighting, date formats, themes, auto-completion \
        and the old program's paths"
            .into(),
    );
    Ok((changes, get("CurrentSession").map(String::from)))
}

fn write_settings(path: &Path, changes: Map<String, Value>) -> Result<()> {
    let mut settings = match fs::read(path) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(Value::Object(settings)) => settings,
            _ => {
                return Err(format!(
                    "{}: the settings file can't be read, so it wasn't changed",
                    path.display()
                ))
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Map::new(),
        Err(error) => return Err(describe(path)(&error)),
    };
    settings.extend(changes);
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).map_err(|e| describe(folder)(&e))?;
    }
    let bytes = Value::Object(settings).to_string();
    notepad_storage::write_atomic(path, bytes.as_bytes()).map_err(|e| describe(path)(&e))
}

// ----- The whole import -----

/// Whether a session has nothing worth keeping, like the one created at the first start.
fn is_empty(store: &Store) -> bool {
    let view = store.view();
    view.closed.is_empty()
        && view.tabs.iter().all(|tab| {
            tab.path.is_none()
                && store
                    .stored_text(tab.id)
                    .is_ok_and(|stored| stored.text.is_empty())
        })
}

pub fn run(options: &Options) -> Result<Report> {
    let mut report = Report::default();
    let marker = options.data.join(MARKER);
    if marker.exists() && !options.again && !options.dry_run {
        return Err(format!(
            "The data has already been imported ({}). Use --again to import it once more.",
            marker.display()
        ));
    }
    let database = options.old.join(DATABASE);
    let old = read_database(&database)?;
    report.lines.push(format!("Read {}", database.display()));
    let (settings, current_session) = convert_settings(&options.old.join(SETTINGS), &mut report)?;

    let mut store = if options.dry_run {
        None
    } else {
        let store = Store::open(&options.data, "Default", CLOSED_TABS);
        Some(store.map_err(|e| format!("{e}. Close ScriptNotepad Next first."))?)
    };
    let replaced = store.as_ref().filter(|store| {
        store.sessions().is_ok_and(|sessions| sessions.len() == 1) && is_empty(store)
    });
    let replaced = replaced.map(|store| store.view().id);
    let mut names: HashSet<String> = match &store {
        Some(store) => {
            let sessions = store.sessions().map_err(|e| e.to_string())?;
            let others = sessions
                .into_iter()
                .filter(|session| Some(session.id) != replaced);
            others.map(|session| session.name.to_lowercase()).collect()
        }
        None => HashSet::new(),
    };

    let mut opened = None;
    for session in &old.sessions {
        let mut name = session.name.clone();
        let mut number = 1;
        while names.contains(&name.to_lowercase()) {
            number += 1;
            name = match number {
                2 => format!("{} (imported)", session.name),
                _ => format!("{} (imported {number})", session.name),
            };
        }
        names.insert(name.to_lowercase());
        let imported = convert_session(session, name, &mut report);
        if let Some(store) = &mut store {
            let id = store.import_session(imported).map_err(|e| e.to_string())?;
            if opened.is_none() || current_session.as_deref() == Some(session.name.as_str()) {
                opened = Some(id);
            }
        }
    }

    let history_path = options.data.join("search.json");
    let existing = fs::read(&history_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let (history, added) = merge_history(existing, &old);
    let total = old.history.len() + old.folders.len() + old.filters.len();
    report
        .lines
        .push(format!("{added} of {total} search history entries"));
    if added < total {
        report.not_imported.push(format!(
            "{} older or repeated search history entries, because the new program keeps the {HISTORY_LENGTH} latest of each kind",
            total - added
        ));
    }
    if old.other_texts > 0 {
        report.not_imported.push(format!(
            "{} regular expressions for sorting",
            old.other_texts
        ));
    }
    if old.plugins > 0 {
        report.not_imported.push(format!(
            "{} plugins, because the new program has none",
            old.plugins
        ));
    }
    report
        .not_imported
        .push("folding and the zoom of each tab".into());

    let Some(mut store) = store else {
        report
            .lines
            .push(format!("{} code snippets", old.snippets.len()));
        report
            .lines
            .push("Nothing was written, because this was a dry run.".into());
        return Ok(report);
    };
    if let Some(id) = opened {
        store.switch_session(id).map_err(|e| e.to_string())?;
    }
    if let Some(id) = replaced {
        store.delete_session(id).map_err(|e| e.to_string())?;
        report
            .lines
            .push("The empty session of the new program was removed.".into());
    }
    let bytes = history.to_string();
    notepad_storage::write_atomic(&history_path, bytes.as_bytes())
        .map_err(|e| describe(&history_path)(&e))?;
    write_snippets(&options.data.join("scripts"), &old.snippets, &mut report)?;
    write_settings(&options.config, settings)?;
    let done = json!({ "from": database, "at": Local::now().to_rfc3339() });
    notepad_storage::write_atomic(&marker, format!("{done:#}\n").as_bytes())
        .map_err(|e| describe(&marker)(&e))?;
    drop(store);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caret_positions_become_lines_and_columns() {
        let state = |text, caret| {
            let state = view_state(text, caret);
            let position = &state["cursorState"][0]["position"];
            (position["lineNumber"].as_u64(), position["column"].as_u64())
        };
        assert_eq!(state("ab\r\nä😀x\ny", 11), (Some(2), Some(5)));
        assert_eq!(state("a\rb\nc", 4), (Some(3), Some(1)));
        assert_eq!(state("a", 0), (None, None));
        assert_eq!(state("ä", 1), (None, None));
    }

    #[test]
    fn old_values_are_converted() {
        assert_eq!(language(20, None), "json");
        assert_eq!(language(0, Some(r"C:\a\b.PS1")), "powershell");
        assert_eq!(language(0, None), "plaintext");
        assert_eq!(language(99, Some("a.txt")), "plaintext");
        assert_eq!(
            encoding("windows-1252;1252;False;False;False").map(Encoding::name),
            Some("windows-1252")
        );
        assert_eq!(
            encoding("utf-16BE;1201;True;True;False").map(Encoding::name),
            Some("UTF-16BE")
        );
        assert_eq!(time("0001-01-01 00:00:00"), None);
        assert!(time("2026-05-29 14:12:55.2500193").is_some());
        assert!(time("2024-05-09T18:34:54").is_some());
        assert_eq!(file_name(r#"a/b: "c"."#), "a_b_ _c_");
    }
}
