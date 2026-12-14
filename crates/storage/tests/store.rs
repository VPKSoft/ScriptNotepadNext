use std::fs;
use std::path::{Path, PathBuf};

use notepad_documents::{Eol, Format, Stamp};
use notepad_storage::{Error, FileVersion, Recovery, Store};
use serde_json::json;
use tempfile::TempDir;
use uuid::Uuid;

fn open(root: &Path) -> Store {
    Store::open(root, "Default", 3).unwrap()
}

fn session_directory(root: &Path, store: &Store) -> PathBuf {
    root.join("sessions").join(store.view().id.to_string())
}

fn add(store: &mut Store, title: &str, text: &str) -> Uuid {
    let id = store.add_tab(title.into()).unwrap().id;
    assert!(store.save_buffer(id, 1, 1, false, text.as_bytes()).unwrap());
    id
}

fn text(store: &Store, id: Uuid) -> String {
    String::from_utf8(store.load_buffer(id).unwrap()).unwrap()
}

#[test]
fn everything_is_back_after_a_restart() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let first = add(&mut store, "New 1", "ensimmäinen 😀\r\nrivi");
    let second = add(&mut store, "New 2", "b");
    store.set_active(first).unwrap();
    store.set_view_state(second, json!({"line": 7})).unwrap();
    let before = store.view();
    drop(store);

    let mut store = open(root.path());
    assert_eq!(store.view(), before);
    assert_eq!(store.take_recovery(), Recovery::default());
    assert_eq!(text(&store, first), "ensimmäinen 😀\r\nrivi");
    assert_eq!(store.view().active, Some(first));
    assert_eq!(store.view().tabs[1].view_state, json!({"line": 7}));
}

#[test]
fn a_late_save_does_not_replace_a_newer_one() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let id = store.add_tab("a".into()).unwrap().id;
    let epoch = store.begin_epoch();
    assert!(store.save_buffer(id, epoch, 2, false, b"new").unwrap());
    assert!(!store.save_buffer(id, epoch, 1, false, b"old").unwrap());
    assert_eq!(text(&store, id), "new");

    // The revisions start from the beginning when the user interface is loaded again.
    let next = store.begin_epoch();
    assert!(store.save_buffer(id, next, 1, false, b"newest").unwrap());
    assert!(!store.save_buffer(id, epoch, 9, false, b"old page").unwrap());
    assert_eq!(text(&store, id), "newest");
}

#[test]
fn a_damaged_manifest_is_replaced_by_the_backup() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let first = add(&mut store, "New 1", "a");
    // The backup doesn't know about this one yet, so its contents must be recovered.
    let second = add(&mut store, "New 2", "b");
    let directory = session_directory(root.path(), &store);
    drop(store);
    fs::write(directory.join("session.json"), "{\"version\": 1, \"na").unwrap();

    let mut store = open(root.path());
    let recovery = store.take_recovery();
    assert!(recovery.manifest_damaged);
    assert_eq!(recovery.recovered_tabs, 1);
    let view = store.view();
    assert_eq!(view.name, "Default");
    assert_eq!(view.tabs[0].title, "New 1");
    assert_eq!(view.tabs[1].id, second);
    assert_eq!(text(&store, first), "a");
    assert_eq!(text(&store, second), "b");
    let damaged = fs::read_dir(&directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.contains("damaged"));
    assert_eq!(damaged.count(), 1);
}

#[test]
fn contents_survive_without_any_manifest() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let first = add(&mut store, "New 1", "a");
    let second = add(&mut store, "New 2", "b");
    store.add_tab("empty".into()).unwrap();
    let directory = session_directory(root.path(), &store);
    drop(store);
    fs::write(directory.join("session.json"), [0; 64]).unwrap();
    fs::write(directory.join("session.json.bak"), "").unwrap();
    fs::write(root.path().join("workspace.json"), "?").unwrap();

    let mut store = open(root.path());
    assert_eq!(store.take_recovery().recovered_tabs, 2);
    assert_eq!(text(&store, first), "a");
    assert_eq!(text(&store, second), "b");
}

#[test]
fn a_manifest_of_a_newer_version_is_left_alone() {
    let root = TempDir::new().unwrap();
    let store = open(root.path());
    let path = session_directory(root.path(), &store).join("session.json");
    drop(store);
    let newer = r#"{"version": 99, "somethingElse": true}"#;
    fs::write(&path, newer).unwrap();

    let result = Store::open(root.path(), "Default", 3);
    assert!(matches!(result, Err(Error::NewerVersion(_))));
    assert_eq!(fs::read_to_string(&path).unwrap(), newer);
}

#[test]
fn closed_tabs_can_be_reopened_up_to_the_limit() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let ids: Vec<Uuid> = (0..5)
        .map(|i| add(&mut store, &format!("{i}"), &format!("text {i}")))
        .collect();
    for id in &ids[..4] {
        store.close_tab(*id).unwrap();
    }
    let closed = store.view().closed;
    let closed: Vec<Uuid> = closed.iter().map(|closed| closed.document.id).collect();
    assert_eq!(closed, [ids[3], ids[2], ids[1]]);
    let result = store.reopen_tab(ids[0]);
    assert!(matches!(result, Err(Error::UnknownDocument(_))));
    let buffers = session_directory(root.path(), &store).join("buffers");
    assert!(!buffers.join(format!("{}.txt", ids[0])).exists());
    drop(store);

    let mut store = open(root.path());
    assert_eq!(store.take_recovery(), Recovery::default());
    store.reopen_tab(ids[2]).unwrap();
    assert_eq!(store.view().active, Some(ids[2]));
    assert_eq!(text(&store, ids[2]), "text 2");
}

#[test]
fn closing_selects_a_neighbor_and_forgets_empty_tabs() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let first = add(&mut store, "1", "a");
    let second = add(&mut store, "2", "b");
    let empty = store.add_tab("3".into()).unwrap().id;
    store.close_tab(empty).unwrap();
    assert_eq!(store.view().active, Some(second));
    assert!(store.view().closed.is_empty());
    store.set_active(first).unwrap();
    store.close_tab(first).unwrap();
    assert_eq!(store.view().active, Some(second));
    store.close_tab(second).unwrap();
    assert_eq!(store.view().active, None);
}

#[test]
fn sessions_are_separate_and_the_last_one_is_opened() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let default = store.view().id;
    let first = add(&mut store, "1", "a");
    store.create_session("SQL").unwrap();
    assert!(store.view().tabs.is_empty());
    let result = store.load_buffer(first);
    assert!(matches!(result, Err(Error::UnknownDocument(_))));
    add(&mut store, "2", "b");
    store.rename_session("Queries").unwrap();
    drop(store);

    let mut store = open(root.path());
    assert_eq!(store.view().name, "Queries");
    let sessions = store.sessions().unwrap();
    let names: Vec<String> = sessions.into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["Default", "Queries"]);
    store.switch_session(default).unwrap();
    assert_eq!(text(&store, first), "a");
    let result = store.switch_session(Uuid::new_v4());
    assert!(matches!(result, Err(Error::UnknownSession(_))));
    assert_eq!(store.view().id, default);
}

#[test]
fn only_one_instance_can_use_the_folder() {
    let root = TempDir::new().unwrap();
    let store = open(root.path());
    let result = Store::open(root.path(), "Default", 3);
    assert!(matches!(result, Err(Error::InUse(_))));
    drop(store);
    open(root.path());
}

#[test]
fn contents_that_are_not_text_are_refused() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let id = add(&mut store, "1", "a");
    let result = store.save_buffer(id, 2, 1, false, &[0xff, 0xfe]);
    assert!(matches!(result, Err(Error::InvalidText(_))));
    assert_eq!(text(&store, id), "a");
}

#[test]
fn a_change_that_cannot_be_saved_is_not_taken_into_use() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let id = add(&mut store, "1", "a");
    // A folder in the place of the temporary file makes every write of the manifest fail.
    let blocker = session_directory(root.path(), &store).join("session.json.tmp");
    fs::create_dir(&blocker).unwrap();
    let before = store.view();
    assert!(store.close_tab(id).is_err());
    assert_eq!(store.view(), before);
    assert_eq!(text(&store, id), "a");
    fs::remove_dir(&blocker).unwrap();
    store.close_tab(id).unwrap();
}

fn version(path: &str, hash: u64) -> FileVersion {
    FileVersion {
        path: path.into(),
        stamp: Stamp {
            size: 1,
            modified: 2,
            hash,
        },
        format: Format {
            eol: Eol::Cr,
            ..Format::default()
        },
        lossy: false,
    }
}

fn add_file(store: &mut Store, path: &str, text: &str) -> Uuid {
    let file = version(path, 1);
    store
        .add_file_tab(path.into(), "markdown".into(), file, text)
        .unwrap()
}

#[test]
fn the_file_of_a_tab_is_remembered() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let id = add_file(&mut store, "a.md", "text");
    store.save_buffer(id, 1, 1, true, b"changed").unwrap();
    let before = store.view();
    drop(store);

    let store = open(root.path());
    assert_eq!(store.view(), before);
    let document = store.document(id).unwrap();
    assert_eq!(document.path.as_deref(), Some("a.md"));
    assert_eq!(document.format.eol, Eol::Cr);
    assert!(document.modified);
    assert_eq!(store.view().recent, ["a.md"]);
}

#[test]
fn typing_during_saving_leaves_the_tab_modified() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let epoch = store.begin_epoch();
    let id = add_file(&mut store, "a", "");
    let save = |store: &mut Store, revision| {
        store
            .file_saved(
                id,
                "b".into(),
                "plaintext".into(),
                version("b", 2),
                revision,
            )
            .unwrap();
        store.document(id).unwrap().modified
    };

    // Never changed by the user interface.
    let stored = store.stored_text(id).unwrap();
    assert!(!save(&mut store, stored.revision));
    let stored = store.stored_text(id).unwrap();
    store.save_buffer(id, epoch, 1, true, b"1").unwrap();
    assert!(save(&mut store, stored.revision));

    let stored = store.stored_text(id).unwrap();
    assert_eq!(
        (stored.text.as_str(), stored.revision),
        ("1", Some((epoch, 1)))
    );
    assert!(!save(&mut store, stored.revision));
    store.save_buffer(id, epoch, 2, true, b"2").unwrap();
    assert!(save(&mut store, stored.revision));
    // The change is undone.
    store.save_buffer(id, epoch, 3, false, b"1").unwrap();
    assert!(!store.document(id).unwrap().modified);
    assert_eq!(store.view().recent, ["b", "a"]);
}

#[test]
fn reloading_replaces_the_contents_and_keeping_does_not() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let id = add_file(&mut store, "a", "old");
    store.save_buffer(id, 1, 1, true, b"mine").unwrap();
    let stamp = version("a", 7).stamp;
    store.set_stamp(id, Some(stamp), true).unwrap();
    let document = store.document(id).unwrap();
    assert!(document.modified && document.stamp == Some(stamp));
    assert_eq!(text(&store, id), "mine");

    store.file_reloaded(id, version("a", 8), "theirs").unwrap();
    assert!(!store.document(id).unwrap().modified);
    assert_eq!(text(&store, id), "theirs");
}

#[test]
fn changing_the_format_modifies_only_files() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let untitled = add(&mut store, "New 1", "x");
    let file = add_file(&mut store, "a", "x");
    for (id, modified) in [(untitled, false), (file, true)] {
        let current = store.document(id).unwrap().format;
        store.set_format(id, current).unwrap();
        assert!(!store.document(id).unwrap().modified);
        store
            .set_format(
                id,
                Format {
                    bom: true,
                    ..current
                },
            )
            .unwrap();
        assert_eq!(store.document(id).unwrap().modified, modified);
    }
}

#[test]
fn tabs_can_be_moved() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let a = add(&mut store, "a", "x");
    add(&mut store, "b", "x");
    add(&mut store, "c", "x");
    let mut order = |index| {
        store.move_tab(a, index).unwrap();
        store
            .view()
            .tabs
            .into_iter()
            .map(|tab| tab.title)
            .collect::<String>()
    };
    assert_eq!(order(1), "bac");
    assert_eq!(order(99), "bca");
    assert_eq!(order(0), "abc");
}

#[test]
fn only_a_closed_session_can_be_deleted() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let first = store.view().id;
    assert!(matches!(
        store.delete_session(first),
        Err(Error::SessionOpen(_))
    ));
    store.create_session("Second").unwrap();
    store.delete_session(first).unwrap();
    assert!(matches!(
        store.delete_session(first),
        Err(Error::UnknownSession(_))
    ));
    assert_eq!(store.sessions().unwrap().len(), 1);
    assert_eq!(
        fs::read_dir(root.path().join("sessions")).unwrap().count(),
        1
    );
}

#[test]
fn a_manifest_of_the_first_version_is_read() {
    let root = TempDir::new().unwrap();
    let mut store = open(root.path());
    let id = add(&mut store, "New 1", "x");
    let manifest = session_directory(root.path(), &store).join("session.json");
    drop(store);
    let tab = json!({"id": id, "title": "New 1", "language": "plaintext", "viewState": null});
    let old = json!({"version": 1, "name": "Old", "active": id, "tabs": [tab], "closed": []});
    fs::write(&manifest, old.to_string()).unwrap();

    let mut store = open(root.path());
    assert_eq!(store.take_recovery(), Recovery::default());
    assert_eq!(store.document(id).unwrap().format, Format::default());
    assert_eq!(store.view().name, "Old");
    assert!(fs::read_to_string(&manifest)
        .unwrap()
        .contains("\"version\": 2"));
}
