//! Reads and writes the user's text files.
//!
//! - [`text`] converts between bytes and text: encoding, byte order mark and line endings.
//! - [`file`](mod@file) accesses the disk and notices changes made by other programs.

pub mod file;
pub mod text;

pub use file::{Check, Stamp};
pub use text::{Decoded, Encoding, Eol, Format, Unmappable};
