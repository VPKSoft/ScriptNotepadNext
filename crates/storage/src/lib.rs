//! Keeps the contents of the open tabs in plain files, so nothing needs to be saved by the user.
//!
//! ```text
//! <root>/
//!   lock                        held by the running instance
//!   workspace.json              the active session
//!   sessions/<session id>/
//!     session.json              the tabs and their metadata
//!     session.json.bak          the version before the latest change
//!     buffers/<document id>.txt the contents, always UTF-8
//! ```
//!
//! Rules that keep the contents safe:
//! - Files are replaced atomically, so a crash leaves either the old or the new version.
//! - A buffer is created before the manifest mentions it and deleted after the manifest has
//!   forgotten it. Between the two it is an orphan, and orphans are shown as recovered tabs.
//! - Only a damaged manifest is replaced by its backup. If it just can't be read, or was written by
//!   a newer version, opening fails and nothing is changed.

mod atomic;
mod error;
mod manifest;
mod store;

pub use atomic::write as write_atomic;
pub use error::{Error, Result};
pub use manifest::{ClosedDocument, Document};
pub use store::{
    FileVersion, ImportedSession, ImportedTab, Recovery, Revision, SessionInfo, SessionView, Store,
    StoredText,
};
