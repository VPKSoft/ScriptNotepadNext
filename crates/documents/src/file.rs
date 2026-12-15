use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

/// Identifies the contents a file had when it was last read or written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stamp {
    pub size: u64,
    /// Nanoseconds since the Unix epoch.
    pub modified: u64,
    pub hash: u64,
}

impl Stamp {
    fn new(metadata: &Metadata, bytes: &[u8]) -> Self {
        Self {
            size: metadata.len(),
            modified: modified(metadata),
            hash: hash(bytes),
        }
    }
}

/// The size and time of a file, which are fast to read.
pub type Quick = (u64, u64);

/// What has happened to a file since it was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Check {
    Unchanged,
    /// The contents are the same, but the time isn't.
    Touched(Stamp),
    Changed(Quick),
    Deleted,
}

/// Compares a file with its stamp. Reads the contents only if the size or time has changed.
///
/// `known` is the result of an earlier [`Check::Changed`], so that the same version isn't read again.
/// An error means that the state isn't known, e.g. because a network drive isn't available.
pub fn check(path: &Path, stamp: &Stamp, known: Option<Quick>) -> io::Result<Check> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Check::Deleted),
        Err(error) => return Err(error),
    };
    let quick = (metadata.len(), modified(&metadata));
    if quick == (stamp.size, stamp.modified) {
        return Ok(Check::Unchanged);
    }
    if known == Some(quick) || metadata.len() != stamp.size {
        return Ok(Check::Changed(quick));
    }
    let (_, current) = read(path)?;
    Ok(
        if current.hash == stamp.hash && current.size == stamp.size {
            Check::Touched(current)
        } else {
            Check::Changed(quick)
        },
    )
}

pub fn read(path: &Path) -> io::Result<(Vec<u8>, Stamp)> {
    let mut file = File::open(path)?;
    // Read before the contents: if the file changes during the reading, the next check notices it.
    let metadata = file.metadata()?;
    let mut bytes = Vec::with_capacity(usize::try_from(metadata.len()).unwrap_or(0));
    file.read_to_end(&mut bytes)?;
    let stamp = Stamp::new(&metadata, &bytes);
    Ok((bytes, stamp))
}

/// Writes the contents into the existing file, if there is one.
///
/// The file isn't replaced by a new one, because that would lose its permissions, owner, links and
/// alternate streams. A crash can therefore leave it half written, so the caller must have the
/// contents in safety first and must not forget them before this has returned.
pub fn write(path: &Path, bytes: &[u8]) -> io::Result<Stamp> {
    // Truncating when opening would fail with hidden files on Windows, and would empty the file
    // before knowing that there is room for the new contents.
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    let length = bytes.len() as u64;
    let old = file.metadata()?.len();
    if length > old {
        if let Err(error) = file.set_len(length) {
            let _ = file.set_len(old);
            return Err(error);
        }
    }
    file.write_all(bytes)?;
    file.set_len(length)?;
    file.sync_all()?;
    drop(file);
    // The time is final only after the file has been closed.
    Ok(Stamp::new(&fs::metadata(path)?, bytes))
}

fn modified(metadata: &Metadata) -> u64 {
    let time = metadata.modified().ok();
    let since = time.and_then(|time| time.duration_since(UNIX_EPOCH).ok());
    since.map_or(0, |since| {
        u64::try_from(since.as_nanos()).unwrap_or(u64::MAX)
    })
}

/// FNV-1a. The result is stored, so it must stay the same in every version.
pub fn hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    })
}
