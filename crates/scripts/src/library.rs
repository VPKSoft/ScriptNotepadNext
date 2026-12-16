//! The scripts in the scripts folder.
//!
//! A script is an ordinary file. Comments at its start may give its name in the menu, a shortcut,
//! and the command that runs it, in any language's comments:
//!
//! ```text
//! # @name Sort numbers
//! # @shortcut Ctrl+Shift+1
//! # @command python {script}
//! ```

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    /// TypeScript or JavaScript, run in the user interface in a web worker.
    Typescript,
    /// An external program gets the text on its standard input.
    Command,
}

/// A script as the menu shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Script {
    pub path: PathBuf,
    pub name: String,
    pub language: Language,
    pub shortcut: Option<String>,
    /// The program and its arguments for a command script.
    pub command: Option<Vec<String>>,
}

/// What the comments at the start of a script say about it.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Header {
    pub name: Option<String>,
    pub shortcut: Option<String>,
    pub command: Option<Vec<String>>,
}

/// The most of a script that is read for its header.
const HEADER_LENGTH: u64 = 16 * 1024;

/// The text of a comment line, or `None` if the line isn't a comment.
fn comment(line: &str) -> Option<&str> {
    let line = line.trim();
    // Block comments of C-like languages and PowerShell, then line comments.
    for marker in [
        "/**", "/*", "*/", "<#", "#>", "//", "--", "::", "#", ";", "*",
    ] {
        if let Some(rest) = line.strip_prefix(marker) {
            return Some(rest);
        }
    }
    let lower = line.to_ascii_lowercase();
    (lower == "rem" || lower.starts_with("rem ")).then(|| &line[3..])
}

/// Splits a command into its parts at spaces; double quotes keep spaces in a part.
pub fn split_command(command: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut part = String::new();
    let mut quoted = false;
    let mut started = false;
    for c in command.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    parts.push(std::mem::take(&mut part));
                    started = false;
                }
            }
            c => {
                part.push(c);
                started = true;
            }
        }
    }
    if started {
        parts.push(part);
    }
    parts
}

/// Reads the header from the comment lines at the start of a script, up to the first line that isn't
/// a comment or empty.
pub fn parse_header(text: &str) -> Header {
    let mut header = Header::default();
    for line in text.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let Some(comment) = comment(line) else { break };
        let comment = comment.trim();
        let Some(tag) = comment.strip_prefix('@') else {
            continue;
        };
        let (key, value) = tag.split_once(char::is_whitespace).unwrap_or((tag, ""));
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        match key {
            "name" => header.name = Some(value.into()),
            "shortcut" => header.shortcut = Some(value.into()),
            "command" => header.command = Some(split_command(value)),
            _ => {}
        }
    }
    header
}

fn read_header(path: &Path) -> io::Result<Header> {
    let mut start = Vec::new();
    File::open(path)?
        .take(HEADER_LENGTH)
        .read_to_end(&mut start)?;
    // A cut character at the end or a byte order mark doesn't matter.
    let text = String::from_utf8_lossy(&start);
    Ok(parse_header(text.trim_start_matches('\u{feff}')))
}

/// The command that runs a script, by its extension, if the header doesn't give one.
fn default_command(extension: &str) -> Option<Vec<String>> {
    let command: &[&str] = match extension {
        "ps1" if cfg!(windows) => &[
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            "{script}",
        ],
        "ps1" => &["pwsh", "-NoProfile", "-File", "{script}"],
        "py" => &[if cfg!(windows) { "python" } else { "python3" }, "{script}"],
        "sh" => &["sh", "{script}"],
        "bat" | "cmd" if cfg!(windows) => &["cmd", "/d", "/c", "{script}"],
        "rb" => &["ruby", "{script}"],
        "pl" => &["perl", "{script}"],
        // A file-based app of .NET 10 or newer.
        "cs" => &["dotnet", "run", "{script}"],
        _ => return None,
    };
    Some(command.iter().map(|part| (*part).to_string()).collect())
}

/// The scripts in the folder, sorted by name. A missing folder has none. `commands` includes the
/// scripts that run an external program, which mobile systems can't do.
pub fn list(folder: &Path, commands: bool) -> io::Result<Vec<Script>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut scripts = Vec::new();
    for entry in entries {
        let path = entry?.path();
        if !path.is_file() {
            continue;
        }
        let extension = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        // A script that can't be read is left out; it may be being written.
        let Ok(header) = read_header(&path) else {
            continue;
        };
        let (language, command) = match extension.as_str() {
            "ts" | "js" => (Language::Typescript, None),
            _ if !commands => continue,
            _ => match header
                .command
                .clone()
                .or_else(|| default_command(&extension))
            {
                Some(command) if !command.is_empty() => (Language::Command, Some(command)),
                _ => continue,
            },
        };
        let stem = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        scripts.push(Script {
            name: header.name.unwrap_or(stem),
            language,
            shortcut: header.shortcut,
            command,
            path,
        });
    }
    scripts.sort_by_key(|script| script.name.to_lowercase());
    Ok(scripts)
}

/// What [`create`] makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Template {
    Typescript,
    /// A file-based app of .NET 10 or newer.
    Csharp,
    /// PowerShell on Windows, a shell script elsewhere.
    Command,
}

/// A file name that works on every system.
fn file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() {
        "script".into()
    } else {
        cleaned
    }
}

/// Creates a script from a template, with a file name that isn't taken, and its name in the header.
/// Returns its path.
pub fn create(folder: &Path, template: Template, name: &str) -> io::Result<PathBuf> {
    let (contents, extension) = match template {
        Template::Typescript => (include_str!("../templates/script.ts"), "ts"),
        Template::Csharp => (include_str!("../templates/script.cs"), "cs"),
        Template::Command if cfg!(windows) => (include_str!("../templates/script.ps1"), "ps1"),
        Template::Command => (include_str!("../templates/script.sh"), "sh"),
    };
    fs::create_dir_all(folder)?;
    let header_name: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let header_name = header_name.trim();
    let header_name = if header_name.is_empty() {
        "Script"
    } else {
        header_name
    };
    let base = file_name(name);
    for number in 1.. {
        let stem = if number == 1 {
            base.clone()
        } else {
            format!("{base} ({number})")
        };
        let path = folder.join(format!("{stem}.{extension}"));
        if path.exists() {
            continue;
        }
        let contents = contents.replace("{{name}}", header_name);
        // The templates have Unix line endings; the editor keeps what the file has.
        let contents = if cfg!(windows) {
            contents.replace('\n', "\r\n")
        } else {
            contents
        };
        // A new file, so that a file made at the same moment isn't replaced.
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(contents.as_bytes())?;
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    unreachable!("the numbers don't end")
}
