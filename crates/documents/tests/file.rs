use std::fs::{self, File};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use notepad_documents::file::{check, read, write};
use notepad_documents::Check;
use tempfile::TempDir;

fn file(contents: &[u8]) -> (TempDir, PathBuf) {
    let directory = TempDir::new().unwrap();
    let path = directory.path().join("ä.txt");
    fs::write(&path, contents).unwrap();
    (directory, path)
}

fn set_time(path: &PathBuf, seconds: u64) {
    let file = File::options().write(true).open(path).unwrap();
    file.set_modified(SystemTime::now() + Duration::from_secs(seconds))
        .unwrap();
}

#[test]
fn changes_made_by_others_are_noticed() {
    let (_directory, path) = file(b"one");
    let (bytes, stamp) = read(&path).unwrap();
    assert_eq!(bytes, b"one");
    assert_eq!(check(&path, &stamp, None).unwrap(), Check::Unchanged);

    set_time(&path, 10);
    let Check::Touched(touched) = check(&path, &stamp, None).unwrap() else {
        panic!("only the time has changed");
    };
    assert_eq!(check(&path, &touched, None).unwrap(), Check::Unchanged);

    fs::write(&path, b"two").unwrap();
    set_time(&path, 20);
    let Check::Changed(quick) = check(&path, &stamp, None).unwrap() else {
        panic!("the contents have changed");
    };
    assert_eq!(
        check(&path, &stamp, Some(quick)).unwrap(),
        Check::Changed(quick)
    );

    fs::remove_file(&path).unwrap();
    assert_eq!(check(&path, &stamp, None).unwrap(), Check::Deleted);
}

#[test]
fn writing_keeps_the_file_itself() {
    let (directory, path) = file(b"a long old text");
    let link = directory.path().join("link.txt");
    fs::hard_link(&path, &link).unwrap();

    let stamp = write(&path, b"short").unwrap();
    assert_eq!(fs::read(&link).unwrap(), b"short");
    assert_eq!(check(&path, &stamp, None).unwrap(), Check::Unchanged);
    write(&path, b"a longer text than before").unwrap();
    assert_eq!(fs::read(&link).unwrap(), b"a longer text than before");
}

#[test]
fn a_read_only_file_is_left_alone() {
    let (_directory, path) = file(b"old");
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions.clone()).unwrap();
    let result = write(&path, b"new");
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    fs::set_permissions(&path, permissions).unwrap();
    assert!(result.is_err());
    assert_eq!(fs::read(&path).unwrap(), b"old");
}

#[test]
fn a_new_file_is_created_but_not_its_folder() {
    let directory = TempDir::new().unwrap();
    let path = directory.path().join("new.txt");
    write(&path, b"x").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"x");
    assert!(write(&directory.path().join("missing").join("new.txt"), b"x").is_err());
}
