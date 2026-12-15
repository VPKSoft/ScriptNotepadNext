//! Scripts that change the text of a tab. A script gets the selected text, or the whole text, and
//! returns the new text. A failure leaves the text as it was.
//!
//! - [`library`] finds the scripts in the scripts folder and creates new ones.
//! - [`csharp`] runs C# scripts in a separate .NET process, so that the old scripts work unchanged.
//! - [`process::run_command`] runs scripts in other languages as external programs.
//!
//! TypeScript scripts run in the user interface, in a web worker.

use std::fmt;

use serde::{Deserialize, Serialize};

pub mod csharp;
pub mod library;
pub mod process;

pub use csharp::CsharpHost;
pub use library::{create, list, Input, Language, Script, Template};
pub use process::run_command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FailureKind {
    /// The script has errors; see [`Failure::errors`].
    Compile,
    /// A C# script doesn't have the class and method that are called.
    Entry,
    /// The script failed while running.
    Runtime,
    Timeout,
    Cancelled,
    /// The program that runs the script couldn't be started.
    Start,
    /// The C# add-on or the .NET runtime is missing.
    NoRuntime,
}

/// A compile error, with the line and column in the script starting from one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScriptError {
    pub line: u32,
    pub column: u32,
    pub message: String,
}

/// Why the text wasn't changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub kind: FailureKind,
    pub message: String,
    pub errors: Vec<ScriptError>,
    /// The line of the script where a runtime error happened, if known.
    pub line: Option<u32>,
}

impl Failure {
    pub fn new(kind: FailureKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            errors: Vec::new(),
            line: None,
        }
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Failure {}
