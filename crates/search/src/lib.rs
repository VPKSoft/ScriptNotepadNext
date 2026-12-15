//! Finds and replaces text. One engine is used for tabs and files, so that a pattern gives the same
//! result everywhere.
//!
//! The text is always searched with `\n` as its line ending ([`normalize`]). The results are
//! converted to the positions of the editor ([`text::positions`]) or applied to the original text
//! ([`text::replace`]).

use std::fmt;

pub mod folder;
pub mod pattern;
pub mod text;

pub use folder::Folder;
pub use pattern::{normalize, Found, Mode, Query, Replacement, Searcher};
pub use text::{Position, Preview};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The pattern isn't valid, or it needs too much work with this text.
    Pattern(String),
    Folder(String),
    Cancelled,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Pattern(message) | Self::Folder(message) => f.write_str(message),
            Self::Cancelled => f.write_str("The search was cancelled"),
        }
    }
}

impl std::error::Error for Error {}
