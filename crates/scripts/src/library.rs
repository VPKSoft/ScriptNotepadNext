//! The scripts in the scripts folder.
//!
//! A script is an ordinary file. An optional JSON file with the same name beside it gives its name
//! in the menu, a shortcut, and for other languages the command that runs it:
//!
//! ```json
//! { "name": "Sort numbers", "shortcut": "Ctrl+Shift+1", "command": ["python", "{script}"] }
//! ```

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    /// Runs in the C# host, as in the old program.
    Csharp,
    /// Runs in the user interface, in a web worker.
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
    /// What a C# script gets, if its JSON file says it; see [`Script::gets_lines`].
    pub input: Option<Input>,
}

/// What a C# script gets: the whole text, or a list of lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Input {
    Text,
    Lines,
}

impl Script {
    /// Whether a C# script gets a list of lines. The old program stored this with the script; the importer writes it
    /// to the JSON file. Otherwise the class in the code tells it.
    pub fn gets_lines(&self, code: &str) -> bool {
        match self.input {
            Some(input) => input == Input::Lines,
            None => {
                code.contains("class ManipulateLineLines") && !code.contains("class ManipulateText")
            }
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Manifest {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shortcut: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    input: Option<Input>,
}

/// The command that runs a script, by its extension, if the manifest doesn't give one.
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
        _ => return None,
    };
    Some(command.iter().map(|part| (*part).to_string()).collect())
}

fn read_manifest(path: &Path) -> Manifest {
    // A broken manifest makes the script appear with its defaults, which is easy to notice and fix.
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// The scripts in the folder, sorted by name. A missing folder has none.
pub fn list(folder: &Path) -> io::Result<Vec<Script>> {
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
        if extension == "json" {
            continue;
        }
        let manifest = read_manifest(&path.with_extension("json"));
        let (language, command) = match extension.as_str() {
            "csx" => (Language::Csharp, None),
            "ts" | "js" => (Language::Typescript, None),
            _ => match manifest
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
            name: manifest
                .name
                .filter(|name| !name.trim().is_empty())
                .unwrap_or(stem),
            language,
            shortcut: manifest.shortcut,
            command,
            input: manifest.input,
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
    /// A C# script that gets the whole text.
    CsharpText,
    /// A C# script that gets a list of lines.
    CsharpLines,
    Typescript,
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

/// Creates a script from a template, with a file name that isn't taken. Returns its path.
pub fn create(folder: &Path, template: Template, name: &str) -> io::Result<PathBuf> {
    let (contents, extension) = match template {
        Template::CsharpText => (include_str!("../templates/text.csx"), "csx"),
        Template::CsharpLines => (include_str!("../templates/lines.csx"), "csx"),
        Template::Typescript => (include_str!("../templates/script.ts"), "ts"),
        Template::Command if cfg!(windows) => (include_str!("../templates/script.ps1"), "ps1"),
        Template::Command => (include_str!("../templates/script.sh"), "sh"),
    };
    fs::create_dir_all(folder)?;
    let base = file_name(name);
    for number in 1.. {
        let stem = if number == 1 {
            base.clone()
        } else {
            format!("{base} ({number})")
        };
        let path = folder.join(format!("{stem}.{extension}"));
        let manifest = path.with_extension("json");
        if path.exists() || manifest.exists() {
            continue;
        }
        // The templates have Unix line endings; the editor keeps what the file has.
        let contents = if cfg!(windows) {
            contents.replace('\n', "\r\n")
        } else {
            contents.into()
        };
        fs::write(&path, contents)?;
        if stem != name {
            let manifest_contents = Manifest {
                name: Some(name.into()),
                ..Manifest::default()
            };
            let json = serde_json::to_string_pretty(&manifest_contents).expect("a plain structure");
            fs::write(manifest, json + "\n")?;
        }
        return Ok(path);
    }
    unreachable!("the numbers don't end")
}
