use std::fs;
use std::path::{Path, PathBuf};

use notepad_storage::{Error, Recovery, Store};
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
    assert!(store.save_buffer(id, 1, 1, text.as_bytes()).unwrap());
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
    assert!(store.save_buffer(id, epoch, 2, b"new").unwrap());
    assert!(!store.save_buffer(id, epoch, 1, b"old").unwrap());
    assert_eq!(text(&store, id), "new");

    // The revisions start from the beginning when the user interface is loaded again.
    let next = store.begin_epoch();
    assert!(store.save_buffer(id, next, 1, b"newest").unwrap());
    assert!(!store.save_buffer(id, epoch, 9, b"old page").unwrap());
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
    let result = store.save_buffer(id, 2, 1, &[0xff, 0xfe]);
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
