use std::fs;

use notepad_documents::backup::{can_revert, revert_last, Backup, Reverted, Skipped};
use tempfile::TempDir;

#[test]
fn a_change_of_many_files_can_be_reverted() {
    let directory = TempDir::new().unwrap();
    let root = directory.path().join("backups");
    let path = |name: &str| directory.path().join(name);
    assert!(!can_revert(&root));
    assert_eq!(revert_last(&root).unwrap(), Reverted::default());

    for name in ["a", "b", "c"] {
        fs::write(path(name), format!("old {name}")).unwrap();
    }
    let mut backup = Backup::create(&root).unwrap();
    for name in ["a", "b", "c"] {
        let old = format!("old {name}");
        backup
            .write(&path(name), old.as_bytes(), b"new \xFF")
            .unwrap();
        assert_eq!(fs::read(path(name)).unwrap(), b"new \xFF");
    }
    backup.finish();
    assert!(can_revert(&root));

    // Later changes are never lost.
    fs::write(path("b"), "newest").unwrap();
    fs::remove_file(path("c")).unwrap();
    let result = revert_last(&root).unwrap();
    assert_eq!(result.files, 1);
    assert_eq!(result.skipped[0], (path("b"), Skipped::Changed));
    assert!(matches!(&result.skipped[1], (_, Skipped::Error(_))));
    assert_eq!(fs::read_to_string(path("a")).unwrap(), "old a");
    assert_eq!(fs::read_to_string(path("b")).unwrap(), "newest");
    assert!(!can_revert(&root));
}

#[test]
fn only_the_latest_backups_are_kept() {
    let directory = TempDir::new().unwrap();
    let root = directory.path().join("backups");
    let file = directory.path().join("a");
    fs::write(&file, "0").unwrap();
    for number in 1..=8 {
        let mut backup = Backup::create(&root).unwrap();
        let (old, new) = ((number - 1).to_string(), number.to_string());
        backup.write(&file, old.as_bytes(), new.as_bytes()).unwrap();
        backup.finish();
    }
    Backup::create(&root).unwrap().finish();
    // The unused one took the place of the oldest.
    for expected in ["7", "6", "5", "4"] {
        assert_eq!(revert_last(&root).unwrap().files, 1);
        assert_eq!(fs::read_to_string(&file).unwrap(), expected);
    }
    assert!(!can_revert(&root));
}
