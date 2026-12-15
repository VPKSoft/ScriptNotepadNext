use std::fs;
use std::path::Path;

use notepad_storage::Store;
use rusqlite::{params, Connection};
use scriptnotepad_import::{run, Options, DATABASE, MARKER, SETTINGS};
use serde_json::{json, Value};
use tempfile::TempDir;

/// The tables of the old program, as its migrations created them.
const SCHEMA: &str = r#"
CREATE TABLE "FileSessions" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "SessionName" TEXT, "TemporaryFilePath" TEXT, "ApplicationDataDirectory" TEXT, "UseFileSystemOnContents" INTEGER NOT NULL);
CREATE TABLE "FileSaves" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "EncodingAsString" TEXT NOT NULL DEFAULT '''utf-8;65001;True;False;False''', "ExistsInFileSystem" INTEGER NOT NULL, "FileNameFull" TEXT NOT NULL, "FileName" TEXT NOT NULL, "FilePath" TEXT, "FileSystemModified" DATETIME NOT NULL, "FileSystemSaved" DATETIME NOT NULL, "DatabaseModified" DATETIME NOT NULL, "LexerType" INTEGER NOT NULL, "UseFileSystemOnContents" INTEGER, "TemporaryFileSaveName" TEXT, "FileContents" BLOB, "VisibilityOrder" INTEGER NOT NULL DEFAULT -1, "IsActive" INTEGER NOT NULL, "IsHistory" INTEGER NOT NULL, "CurrentCaretPosition" INTEGER NOT NULL, "UseSpellChecking" INTEGER NOT NULL, "EditorZoomPercentage" INTEGER NOT NULL DEFAULT 100, "SessionId" INTEGER NOT NULL, "FoldSave" TEXT NOT NULL DEFAULT '');
CREATE TABLE "MiscellaneousTextEntries" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "TextValue" TEXT NOT NULL, "TextType" INTEGER NOT NULL, "Added" DATETIME NOT NULL, "SessionId" INTEGER NOT NULL);
CREATE TABLE "Plugins" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "FileNameFull" TEXT NOT NULL);
CREATE TABLE "RecentFiles" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "FileNameFull" TEXT NOT NULL, "FileName" TEXT NOT NULL, "FilePath" TEXT, "ClosedDateTime" DATETIME NOT NULL, "EncodingAsString" TEXT NOT NULL, "SessionId" INTEGER NOT NULL);
CREATE TABLE "SearchAndReplaceHistories" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "SearchOrReplaceText" TEXT NOT NULL, "CaseSensitive" INTEGER NOT NULL, "SearchAndReplaceSearchType" INTEGER NOT NULL, "SearchAndReplaceType" INTEGER NOT NULL, "Added" DATETIME NOT NULL, "SessionId" INTEGER NOT NULL);
CREATE TABLE "CodeSnippets" ("Id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "ScriptContents" TEXT, "ScriptName" TEXT NOT NULL, "Modified" DATETIME NOT NULL, "ScriptLanguage" INTEGER NOT NULL, "ScriptTextManipulationType" INTEGER NOT NULL);
"#;

const UTF8: &str = "utf-8;65001;True;False;False";
const NONE: &str = "0001-01-01 00:00:00";

struct Tab<'a> {
    session: i64,
    name: &'a str,
    file: Option<&'a Path>,
    encoding: &'a str,
    contents: &'a [u8],
    order: i64,
    active: bool,
    history: bool,
    modified: &'a str,
}

impl Default for Tab<'_> {
    fn default() -> Self {
        Self {
            session: 1,
            name: "new 1",
            file: None,
            encoding: UTF8,
            contents: b"",
            order: 0,
            active: false,
            history: false,
            modified: "2026-01-01 10:00:00.1234567",
        }
    }
}

fn add(connection: &Connection, tab: Tab) {
    let full = tab
        .file
        .map_or(tab.name.to_string(), |path| path.display().to_string());
    let folder = tab
        .file
        .map(|path| path.parent().unwrap().display().to_string());
    connection
        .execute(
            "INSERT INTO FileSaves (EncodingAsString, ExistsInFileSystem, FileNameFull, FileName, FilePath,
                FileSystemModified, FileSystemSaved, DatabaseModified, LexerType, UseFileSystemOnContents,
                FileContents, VisibilityOrder, IsActive, IsHistory, CurrentCaretPosition, UseSpellChecking,
                SessionId)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, 0, 0, ?8, ?9, ?10, ?11, 0, 0, ?12)",
            params![
                tab.encoding,
                tab.file.is_some(),
                full,
                tab.name,
                folder,
                NONE,
                tab.modified,
                tab.contents,
                tab.order,
                tab.active,
                tab.history,
                tab.session
            ],
        )
        .unwrap();
}

/// An old program folder with a database and settings, and a folder for the user's files.
fn old_program(root: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
    let old = root.join("old");
    let files = root.join("files");
    fs::create_dir_all(&old).unwrap();
    fs::create_dir_all(&files).unwrap();
    fs::write(files.join("same.txt"), b"\xEF\xBB\xBFsame text\r\n").unwrap();
    fs::write(files.join("changed.txt"), "changed on the disk").unwrap();
    fs::write(old.join("contents.tmp"), "kept outside the database").unwrap();

    let connection = Connection::open(old.join(DATABASE)).unwrap();
    connection.execute_batch(SCHEMA).unwrap();
    connection
        .execute_batch(
            "INSERT INTO FileSessions (SessionName, UseFileSystemOnContents) VALUES ('Default', 0), ('Work', 0);
            INSERT INTO RecentFiles (FileNameFull, FileName, ClosedDateTime, EncodingAsString, SessionId)
                VALUES ('C:\\old.txt', 'old.txt', '2025-01-01 00:00:00', 'utf-8', 1),
                       ('C:\\new.txt', 'new.txt', '2026-01-01 00:00:00', 'utf-8', 1),
                       ('C:\\old.txt', 'old.txt', '2024-01-01 00:00:00', 'utf-8', 1);
            INSERT INTO SearchAndReplaceHistories (SearchOrReplaceText, CaseSensitive, SearchAndReplaceSearchType,
                SearchAndReplaceType, Added, SessionId)
                VALUES ('older', 0, 1, 0, '2025-01-01 00:00:00', 1), ('newer', 0, 4, 0, '2026-01-01 00:00:00', 1),
                       ('$1x', 0, 4, 1, '2026-01-01 00:00:00', 1), ('kept', 0, 1, 0, '2024-01-01 00:00:00', 1);
            INSERT INTO MiscellaneousTextEntries (TextValue, TextType, Added, SessionId)
                VALUES ('C:\\code', 0, '2026-01-01', 1), ('*.cs;*.txt', 1, '2026-01-01', 1), ('^a', 2, '2026-01-01', 1);
            INSERT INTO CodeSnippets (ScriptContents, ScriptName, Modified, ScriptLanguage, ScriptTextManipulationType)
                VALUES ('return text;', 'Upper: case?', '2024-01-01', 0, 0), ('return lines;', 'Sort', '2024-01-01', 0, 1);",
        )
        .unwrap();
    let windows_1252 = "windows-1252;1252;False;False;False";
    let utf16 = "utf-16;1200;True;False;False";
    let wide: Vec<u8> = [0xFF, 0xFE]
        .into_iter()
        .chain("wide 😀".encode_utf16().flat_map(u16::to_le_bytes))
        .collect();
    add(
        &connection,
        Tab {
            name: "new 1",
            contents: b"\xEF\xBB\xBFfirst\r\nline",
            ..Tab::default()
        },
    );
    add(
        &connection,
        Tab {
            name: "latin",
            encoding: windows_1252,
            contents: b"p\xE4iv\xE4 \x80",
            order: 1,
            active: true,
            ..Tab::default()
        },
    );
    add(
        &connection,
        Tab {
            name: "wide",
            encoding: utf16,
            contents: &wide,
            order: 2,
            ..Tab::default()
        },
    );
    let same = files.join("same.txt");
    add(
        &connection,
        Tab {
            name: "same.txt",
            file: Some(&same),
            contents: b"\xEF\xBB\xBFsame text\r\n",
            order: 3,
            ..Tab::default()
        },
    );
    let changed = files.join("changed.txt");
    add(
        &connection,
        Tab {
            name: "changed.txt",
            file: Some(&changed),
            contents: b"the tab's version",
            order: 4,
            ..Tab::default()
        },
    );
    let missing = files.join("missing.txt");
    add(
        &connection,
        Tab {
            name: "missing.txt",
            file: Some(&missing),
            contents: b"no file",
            order: 5,
            ..Tab::default()
        },
    );
    add(
        &connection,
        Tab {
            name: "closed later",
            contents: b"later",
            history: true,
            modified: "2026-02-01 00:00:00",
            ..Tab::default()
        },
    );
    add(
        &connection,
        Tab {
            name: "closed earlier",
            contents: b"earlier",
            history: true,
            modified: "2025-02-01 00:00:00",
            ..Tab::default()
        },
    );
    add(
        &connection,
        Tab {
            name: "closed empty",
            history: true,
            ..Tab::default()
        },
    );
    add(
        &connection,
        Tab {
            session: 2,
            name: "work",
            contents: b"work text",
            ..Tab::default()
        },
    );
    connection
        .execute(
            "INSERT INTO FileSaves (EncodingAsString, ExistsInFileSystem, FileNameFull, FileName, FileSystemModified,
                FileSystemSaved, DatabaseModified, LexerType, UseFileSystemOnContents, TemporaryFileSaveName,
                VisibilityOrder, IsActive, IsHistory, CurrentCaretPosition, UseSpellChecking, SessionId)
            VALUES (?1, 0, 'outside', 'outside', ?2, ?2, ?2, 20, 1, ?3, 1, 0, 0, 4, 0, 2)",
            params![UTF8, NONE, old.join("contents.tmp").display().to_string()],
        )
        .unwrap();
    drop(connection);

    fs::write(
        old.join(SETTINGS),
        "\u{feff}<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<settings>\n\
        <setting EditorFontName=\"Consolas\" secure=\"0\" />\n<setting EditorFontSize=\"10\" secure=\"0\" />\n\
        <setting EditorTabWidth=\"8\" secure=\"0\" />\n<setting EditorUseTabs=\"True\" secure=\"0\" />\n\
        <setting CultureName=\"fi-FI\" secure=\"0\" />\n<setting CurrentSession=\"Work\" secure=\"0\" />\n\
        </settings>\n",
    )
    .unwrap();
    (old, files)
}

fn make_options(root: &Path, old: &Path) -> Options {
    Options {
        old: old.into(),
        data: root.join("data"),
        config: root.join("config").join("config.json"),
        dry_run: false,
        again: false,
    }
}

fn texts(store: &Store) -> Vec<(String, String)> {
    let view = store.view();
    view.tabs
        .iter()
        .map(|tab| (tab.title.clone(), store.stored_text(tab.id).unwrap().text))
        .collect()
}

#[test]
fn everything_is_imported() {
    let root = TempDir::new().unwrap();
    let (old, files) = old_program(root.path());
    let database = fs::read(old.join(DATABASE)).unwrap();
    let options = make_options(root.path(), &old);
    // The settings that the old program doesn't have are kept.
    fs::create_dir_all(options.config.parent().unwrap()).unwrap();
    fs::write(&options.config, r#"{"dark_mode":true,"font_size":20}"#).unwrap();
    // The new program has been started once, and has an empty session.
    drop(Store::open(&options.data, "Default", 100).unwrap());

    let dry = run(&Options {
        dry_run: true,
        ..make_options(root.path(), &old)
    })
    .unwrap();
    assert!(dry.to_string().contains("dry run"), "{dry}");
    assert!(!options.data.join("search.json").exists());

    let report = run(&options).unwrap().to_string();
    println!("{report}");
    assert!(
        report.contains(
            "Session \"Default\" as \"Default\": 6 tabs (3 with a file, 2 of them different"
        ),
        "{report}"
    );
    assert!(report.contains("2 of 3 closed tabs"), "{report}");
    assert!(report.contains("1 empty closed tabs"), "{report}");
    assert!(
        report.contains("1 regular expressions for sorting"),
        "{report}"
    );
    assert!(
        report.contains("The empty session of the new program was removed"),
        "{report}"
    );
    // The old data isn't changed.
    assert_eq!(fs::read(old.join(DATABASE)).unwrap(), database);

    let mut store = Store::open(&options.data, "unused", 100).unwrap();
    let sessions = store.sessions().unwrap();
    let names: Vec<_> = sessions
        .iter()
        .map(|session| session.name.as_str())
        .collect();
    assert_eq!(names, ["Default", "Work"]);
    // The session that was used last in the old program is opened.
    assert_eq!(store.view().name, "Work");
    let work = texts(&store);
    assert_eq!(
        work,
        [
            ("work".into(), "work text".into()),
            ("outside".into(), "kept outside the database".into())
        ]
    );
    let outside = &store.view().tabs[1];
    assert_eq!(outside.language, "json");
    assert_eq!(
        outside.view_state["cursorState"][0]["position"],
        json!({ "lineNumber": 1, "column": 5 })
    );

    store.switch_session(sessions[0].id).unwrap();
    let view = store.view();
    let expected = [
        ("new 1", "first\r\nline"),
        ("latin", "päivä €"),
        ("wide", "wide 😀"),
        ("same.txt", "same text\r\n"),
        ("changed.txt", "the tab's version"),
        ("missing.txt", "no file"),
    ];
    let expected: Vec<(String, String)> = expected
        .iter()
        .map(|(a, b)| ((*a).into(), (*b).into()))
        .collect();
    assert_eq!(texts(&store), expected);
    assert_eq!(view.active, Some(view.tabs[1].id));
    let tab = |index: usize| &view.tabs[index];
    assert_eq!(
        (tab(0).format.bom, tab(0).format.eol.as_str()),
        (false, "\r\n")
    );
    assert_eq!(tab(1).format.encoding.name(), "windows-1252");
    assert_eq!(
        (tab(2).format.encoding.name(), tab(2).format.bom),
        ("UTF-16LE", true)
    );
    // The same text as in the file: nothing to save.
    assert_eq!(
        tab(3).path.as_deref(),
        Some(files.join("same.txt").to_str().unwrap())
    );
    assert!(!tab(3).modified && tab(3).format.bom);
    assert_eq!(
        tab(3).stamp,
        Some(
            notepad_documents::file::read(&files.join("same.txt"))
                .unwrap()
                .1
        )
    );
    // Different or missing: the program asks which to keep.
    for index in [4, 5] {
        assert!(tab(index).modified);
        assert!(tab(index).stamp.is_some_and(|stamp| stamp.modified == 0));
    }
    let closed: Vec<_> = view
        .closed
        .iter()
        .map(|closed| closed.document.title.as_str())
        .collect();
    assert_eq!(closed, ["closed later", "closed earlier"]);
    assert!(view.closed[0].closed_at > view.closed[1].closed_at);
    assert_eq!(view.recent, [r"C:\new.txt", r"C:\old.txt"]);
    drop(store);

    let history: Value =
        serde_json::from_slice(&fs::read(options.data.join("search.json")).unwrap()).unwrap();
    assert_eq!(history["searches"], json!(["newer", "older", "kept"]));
    assert_eq!(history["replacements"], json!(["$1x"]));
    assert_eq!(history["folders"], json!([r"C:\code"]));
    assert_eq!(history["filters"], json!(["*.cs;*.txt"]));

    let scripts = options.data.join("scripts");
    assert_eq!(
        fs::read_to_string(scripts.join("Upper_ case_.csx")).unwrap(),
        "return text;"
    );
    let manifest: Value =
        serde_json::from_slice(&fs::read(scripts.join("Sort.json")).unwrap()).unwrap();
    assert_eq!(
        manifest,
        json!({ "name": "Sort", "language": "csharp", "input": "lines" })
    );

    let settings: Value = serde_json::from_slice(&fs::read(&options.config).unwrap()).unwrap();
    assert_eq!(
        settings,
        json!({ "dark_mode": true, "font_family": "Consolas", "font_size": 13, "tab_size": 8,
            "insert_spaces": false, "locale": "fi" })
    );

    // Not twice by accident.
    assert!(options.data.join(MARKER).exists());
    let error = run(&options).err().unwrap();
    assert!(error.contains("--again"), "{error}");
}

#[test]
fn existing_sessions_are_kept() {
    let root = TempDir::new().unwrap();
    let (old, _) = old_program(root.path());
    let options = make_options(root.path(), &old);
    let mut store = Store::open(&options.data, "Default", 100).unwrap();
    let tab = store.add_tab("mine".into()).unwrap();
    let epoch = store.begin_epoch();
    store
        .save_buffer(tab.id, epoch, 1, false, b"my own text")
        .unwrap();
    drop(store);

    run(&options).unwrap();
    // A second import adds the sessions again with other names, and the scripts aren't repeated.
    let report = run(&Options {
        again: true,
        ..make_options(root.path(), &old)
    })
    .unwrap()
    .to_string();
    assert!(report.contains("as \"Default (imported 3)\""), "{report}");

    let mut store = Store::open(&options.data, "unused", 100).unwrap();
    let mut names: Vec<_> = store
        .sessions()
        .unwrap()
        .into_iter()
        .map(|session| session.name)
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "Default",
            "Default (imported 3)",
            "Default (imported)",
            "Work",
            "Work (imported)"
        ]
    );
    let default = store
        .sessions()
        .unwrap()
        .into_iter()
        .find(|session| session.name == "Default")
        .unwrap();
    store.switch_session(default.id).unwrap();
    assert_eq!(
        texts(&store),
        [("mine".to_string(), "my own text".to_string())]
    );
    assert_eq!(
        fs::read_dir(options.data.join("scripts")).unwrap().count(),
        4
    );
}

#[test]
fn the_new_program_must_be_closed() {
    let root = TempDir::new().unwrap();
    let (old, _) = old_program(root.path());
    let options = make_options(root.path(), &old);
    let running = Store::open(&options.data, "Default", 100).unwrap();
    let error = run(&options).err().unwrap();
    assert!(error.contains("Close ScriptNotepad Next first"), "{error}");
    drop(running);
    assert!(run(&Options {
        old: root.path().join("none"),
        ..options
    })
    .is_err());
}
