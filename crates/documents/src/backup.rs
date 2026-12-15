//! Keeps the old contents of files that are changed together, so that the change can be reverted.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::file;

const INDEX: &str = "index.jsonl";
const REVERTED: &str = "-reverted";

/// The number of operations whose backups are kept.
const KEPT: usize = 5;

/// One line of the index.
#[derive(Serialize, Deserialize)]
struct Entry {
    path: PathBuf,
    /// The file with the old contents.
    backup: String,
    old: u64,
    new: u64,
}

/// Changes files so that their old contents are on the disk first.
pub struct Backup {
    directory: PathBuf,
    index: File,
    count: usize,
}

/// The result of [`revert_last`].
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Reverted {
    pub files: usize,
    /// The files that couldn't be reverted, and the reasons.
    pub skipped: Vec<(PathBuf, Skipped)>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Skipped {
    /// The file has been changed again.
    Changed,
    Error(String),
}

impl Backup {
    /// Starts a new operation and removes the backups of the oldest ones.
    pub fn create(root: &Path) -> io::Result<Self> {
        fs::create_dir_all(root)?;
        let existing = operations(root)?;
        let since = SystemTime::now().duration_since(UNIX_EPOCH);
        let now = since.map_or(0, |since| since.as_millis());
        // The latest one must have the greatest name even if the clock is turned back.
        let number = now.max(existing.last().map_or(0, |(last, _)| last + 1));
        let directory = root.join(number.to_string());
        fs::create_dir(&directory)?;
        // Files that couldn't be reverted can be restored by hand until the next operation.
        for entry in fs::read_dir(root)?.flatten() {
            if entry.file_name().to_string_lossy().ends_with(REVERTED) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
        for (_, old) in existing.iter().rev().skip(KEPT - 1) {
            let _ = fs::remove_dir_all(old);
        }
        let index = OpenOptions::new()
            .create(true)
            .append(true)
            .open(directory.join(INDEX))?;
        Ok(Self {
            directory,
            index,
            count: 0,
        })
    }

    /// Replaces the contents of a file. `old` must be what the file has now.
    pub fn write(&mut self, path: &Path, old: &[u8], new: &[u8]) -> io::Result<()> {
        self.count += 1;
        let entry = Entry {
            path: path.into(),
            backup: format!("{}.bak", self.count),
            old: file::hash(old),
            new: file::hash(new),
        };
        let mut backup = File::create(self.directory.join(&entry.backup))?;
        backup.write_all(old)?;
        backup.sync_all()?;
        let mut line = serde_json::to_vec(&entry)?;
        line.push(b'\n');
        self.index.write_all(&line)?;
        self.index.sync_all()?;
        file::write(path, new).map(drop)
    }

    /// Removes the backup if nothing was changed, so that it isn't offered for reverting.
    pub fn finish(self) {
        if self.count == 0 {
            drop(self.index);
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}

/// Whether there is an operation to revert.
pub fn can_revert(root: &Path) -> bool {
    operations(root).is_ok_and(|operations| !operations.is_empty())
}

/// Restores the files of the latest operation, except those that have been changed after it.
pub fn revert_last(root: &Path) -> io::Result<Reverted> {
    let mut result = Reverted::default();
    let Some((_, directory)) = operations(root)?.pop() else {
        return Ok(result);
    };
    let index = fs::read_to_string(directory.join(INDEX))?;
    for line in index.lines() {
        // A line that isn't complete was written just before a crash, and its file wasn't changed.
        let Ok(entry) = serde_json::from_str::<Entry>(line) else {
            continue;
        };
        match revert(&directory, &entry) {
            Ok(true) => result.files += 1,
            Ok(false) => result.skipped.push((entry.path, Skipped::Changed)),
            Err(error) => {
                let reason = Skipped::Error(error.to_string());
                result.skipped.push((entry.path, reason));
            }
        }
    }
    // Keep the old contents if they may still be needed.
    if result.skipped.is_empty() {
        fs::remove_dir_all(&directory)?;
    } else {
        let name = directory.file_name().unwrap_or_default().to_string_lossy();
        fs::rename(&directory, root.join(format!("{name}{REVERTED}")))?;
    }
    Ok(result)
}

fn revert(directory: &Path, entry: &Entry) -> io::Result<bool> {
    let (current, stamp) = file::read(&entry.path)?;
    if stamp.hash == entry.old {
        return Ok(true);
    }
    let old = fs::read(directory.join(&entry.backup))?;
    if stamp.hash != entry.new || current == old {
        return Ok(false);
    }
    file::write(&entry.path, &old)?;
    Ok(true)
}

/// The operations that can be reverted. The latest is last.
fn operations(root: &Path) -> io::Result<Vec<(u128, PathBuf)>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut result = Vec::new();
    for entry in entries {
        let path = entry?.path();
        let name = path.file_name().and_then(|name| name.to_str());
        if let Some(number) = name.and_then(|name| name.parse().ok()) {
            result.push((number, path));
        }
    }
    result.sort();
    Ok(result)
}
