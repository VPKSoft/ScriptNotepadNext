use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use ignore::overrides::OverrideBuilder;
use ignore::{WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};

use crate::Error;

/// The files to search.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub path: PathBuf,
    /// For example `*.txt; *.md; !old/`. Empty means all files.
    pub filter: String,
    pub subfolders: bool,
    pub hidden: bool,
    /// Skip the files listed in `.gitignore` and similar files.
    pub respect_ignore: bool,
    /// Larger files are skipped.
    pub max_size: u64,
}

/// Goes through the files with several threads at the same time, in no particular order.
///
/// `error` gets the problems that prevent reading some file or folder; the others are still visited.
pub fn walk(
    folder: &Folder,
    cancel: &AtomicBool,
    visit: impl Fn(&Path) + Sync,
    error: impl Fn(String) + Sync,
) -> Result<(), Error> {
    let path = &folder.path;
    let describe =
        |error: &dyn std::fmt::Display| Error::Folder(format!("{}: {error}", path.display()));
    std::fs::read_dir(path).map_err(|error| describe(&error))?;

    let mut filters = OverrideBuilder::new(path);
    // "*.TXT" should find "a.txt", as it does elsewhere on systems where the names are the same.
    filters
        .case_insensitive(cfg!(any(windows, target_os = "macos")))
        .map_err(|error| describe(&error))?;
    for filter in folder.filter.split([';', ',', '\n']) {
        let filter = filter.trim().replace('\\', "/");
        if !filter.is_empty() {
            filters.add(&filter).map_err(|error| describe(&error))?;
        }
    }
    let filters = filters.build().map_err(|error| describe(&error))?;

    let walker = WalkBuilder::new(path)
        .standard_filters(false)
        .hidden(!folder.hidden)
        .ignore(folder.respect_ignore)
        .git_ignore(folder.respect_ignore)
        .git_exclude(folder.respect_ignore)
        .git_global(folder.respect_ignore)
        .parents(folder.respect_ignore)
        .require_git(false)
        // Not with overrides(), because they would win over the ignore files.
        .filter_entry(move |entry| {
            let folder = entry.file_type().is_some_and(|kind| kind.is_dir());
            !filters.matched(entry.path(), folder).is_ignore()
        })
        .max_depth((!folder.subfolders).then_some(1))
        .max_filesize(Some(folder.max_size))
        .build_parallel();
    walker.run(|| {
        Box::new(|entry| {
            if cancel.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            match entry {
                Ok(entry) if entry.file_type().is_some_and(|kind| kind.is_file()) => {
                    visit(entry.path())
                }
                Ok(_) => {}
                Err(problem) => error(problem.to_string()),
            }
            WalkState::Continue
        })
    });
    if cancel.load(Ordering::Relaxed) {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}
