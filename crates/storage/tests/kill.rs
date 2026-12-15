//! Kills a process that writes all the time, and checks that nothing is ever half written.

use std::process::{Command, Stdio};
use std::time::Duration;

use notepad_storage::Store;
use tempfile::TempDir;

const ROOT: &str = "STORAGE_KILL_TEST_ROOT";
const LENGTH: usize = 2 * 1024 * 1024;

/// Not a test of its own: the process to kill. Writes contents of one repeated character.
#[test]
#[ignore = "started by the test below"]
fn writer() {
    let Some(root) = std::env::var_os(ROOT) else {
        return;
    };
    let mut store = Store::open(root.as_ref(), "Default", 3).unwrap();
    let epoch = store.begin_epoch();
    let id = match store.view().tabs.first() {
        Some(tab) => tab.id,
        None => store.add_tab("0".into()).unwrap().id,
    };
    // Continue from the previous round, so that the contents differ in every round.
    let start = store.view().tabs[0].view_state.as_u64().unwrap_or(0) + 1;
    for revision in start..=u64::MAX {
        let character = b'a' + u8::try_from(revision % 26).unwrap();
        let text = vec![character; LENGTH];
        store
            .save_buffer(id, epoch, revision, false, &text)
            .unwrap();
        store.set_view_state(id, revision.into()).unwrap();
        let extra = store.add_tab("extra".into()).unwrap().id;
        store.close_tab(extra).unwrap();
    }
}

#[test]
fn killing_the_process_never_damages_the_files() {
    let root = TempDir::new().unwrap();
    let mut versions = std::collections::HashSet::new();
    for round in 0..25_u64 {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["writer", "--exact", "--ignored"])
            .env(ROOT, root.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        std::thread::sleep(Duration::from_millis(150 + round * 17));
        let status = child.try_wait().unwrap();
        assert!(status.is_none(), "the writer failed in round {round}");
        child.kill().unwrap();
        child.wait().unwrap();

        let mut store = Store::open(root.path(), "Default", 3).unwrap();
        assert!(!store.take_recovery().manifest_damaged, "round {round}");
        // On a slow computer the process can be killed before it has saved anything.
        let Some(tab) = store.view().tabs.first().map(|tab| tab.id) else {
            continue;
        };
        let text = store.load_buffer(tab).unwrap();
        if let Some(first) = text.first() {
            assert_eq!(text.len(), LENGTH, "round {round}");
            assert!(text.iter().all(|byte| byte == first), "round {round}");
            versions.insert(*first);
        }
    }
    assert!(
        versions.len() > 5,
        "the writer hardly got to write: {versions:?}"
    );
}
