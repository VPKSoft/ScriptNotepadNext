use std::path::{Path, PathBuf};
use std::{fmt, io};

use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    Io {
        path: PathBuf,
        source: io::Error,
    },
    /// Another instance uses the same folder.
    InUse(PathBuf),
    /// The file was written by a newer version of the application.
    NewerVersion(PathBuf),
    UnknownSession(Uuid),
    /// The open session can't be deleted.
    SessionOpen(Uuid),
    UnknownDocument(Uuid),
    /// The contents aren't UTF-8.
    InvalidText(Uuid),
}

impl Error {
    pub(crate) fn io(path: &Path) -> impl FnOnce(io::Error) -> Self + '_ {
        move |source| Self::Io {
            path: path.to_path_buf(),
            source,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, source } => write!(f, "{}: {source}", path.display()),
            Self::InUse(path) => write!(f, "{} is used by another instance", path.display()),
            Self::NewerVersion(path) => write!(
                f,
                "{} was written by a newer version of the application",
                path.display()
            ),
            Self::UnknownSession(id) => write!(f, "The session {id} doesn't exist"),
            Self::SessionOpen(id) => write!(f, "The session {id} is open"),
            Self::UnknownDocument(id) => write!(f, "The document {id} isn't open"),
            Self::InvalidText(id) => write!(f, "The contents of the document {id} aren't UTF-8"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}
