//! Language servers give the editor completions, hovers and errors over the
//! [Language Server Protocol](https://microsoft.github.io/language-server-protocol/). The program
//! doesn't include any: [`find`] looks for one the user has installed.
//!
//! - [`find`] finds the server of a language and the arguments that make it use stdio.
//! - [`framing`] reads and writes the messages of the protocol.
//!
//! The messages themselves are JSON-RPC and are handled in the user interface.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub mod framing;

/// How to start a language server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Server {
    pub program: PathBuf,
    pub arguments: Vec<OsString>,
}

/// The languages that may have a server, by Monaco's language id.
pub const LANGUAGES: &[&str] = &["csharp"];

/// Where the servers look for the user's installed programs.
#[derive(Debug, Clone, Default)]
pub struct Places {
    /// The folders of the `PATH` variable.
    pub path: Vec<PathBuf>,
    /// The user's home folder.
    pub home: Option<PathBuf>,
}

impl Places {
    /// The places of this computer.
    pub fn of_system() -> Self {
        let path = std::env::var_os("PATH")
            .map(|path| std::env::split_paths(&path).collect())
            .unwrap_or_default();
        let home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        Self { path, home }
    }
}

/// Finds the server of a language.
///
/// `log_folder` is where the server may write its logs, `client_process` the id of this program's
/// process: the server stops when it ends, also if this program crashes.
pub fn find(
    language: &str,
    places: &Places,
    log_folder: &Path,
    client_process: u32,
) -> Option<Server> {
    match language {
        "csharp" => find_roslyn(places).map(|program| Server {
            program,
            arguments: roslyn_arguments(log_folder, client_process),
        }),
        _ => None,
    }
}

/// The name of an executable on this system.
fn executable(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Roslyn's language server, which the C# extension of Visual Studio Code also uses. It is either
/// installed as a .NET tool (`dotnet tool install --global roslyn-language-server --prerelease`), or
/// comes with the extension.
fn find_roslyn(places: &Places) -> Option<PathBuf> {
    let tool = executable("roslyn-language-server");
    let on_path = places
        .path
        .iter()
        .map(|folder| folder.join(&tool))
        .find(|candidate| candidate.is_file());
    if on_path.is_some() {
        return on_path;
    }
    let home = places.home.as_ref()?;
    let global_tool = home.join(".dotnet").join("tools").join(&tool);
    if global_tool.is_file() {
        return Some(global_tool);
    }
    let server = executable("Microsoft.CodeAnalysis.LanguageServer");
    [".vscode", ".vscode-insiders", ".vscode-oss", ".cursor"]
        .iter()
        .filter_map(|editor| {
            newest_extension(
                &home.join(editor).join("extensions"),
                "ms-dotnettools.csharp-",
            )
        })
        .map(|extension| extension.join(".roslyn").join(&server))
        .find(|candidate| candidate.is_file())
}

fn roslyn_arguments(log_folder: &Path, client_process: u32) -> Vec<OsString> {
    let mut arguments: Vec<OsString> = [
        "--stdio",
        "--logLevel",
        "Warning",
        "--telemetryLevel",
        "off",
        "--clientProcessId",
    ]
    .iter()
    .map(OsString::from)
    .collect();
    arguments.push(client_process.to_string().into());
    arguments.push("--extensionLogDirectory".into());
    arguments.push(log_folder.as_os_str().to_owned());
    arguments
}

/// The folder of the newest version of an extension, e.g. `ms-dotnettools.csharp-2.90.60-win32-x64`.
fn newest_extension(folder: &Path, prefix: &str) -> Option<PathBuf> {
    std::fs::read_dir(folder)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let version = name.strip_prefix(prefix)?;
            Some((parse_version(version)?, entry.path()))
        })
        .max_by(|(a, _), (b, _)| a.cmp(b))
        .map(|(_, path)| path)
}

/// The numbers at the start of a version like `2.90.60-win32-x64`.
fn parse_version(text: &str) -> Option<Vec<u64>> {
    let numbers = text.split(['-', '+']).next()?;
    numbers.split('.').map(|part| part.parse().ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "").unwrap();
    }

    #[test]
    fn versions_are_numbers() {
        assert_eq!(parse_version("2.90.60-win32-x64"), Some(vec![2, 90, 60]));
        assert_eq!(parse_version("11.10.7"), Some(vec![11, 10, 7]));
        assert_eq!(parse_version("next"), None);
    }

    #[test]
    fn the_newest_extension_is_used() {
        let home = tempfile::tempdir().unwrap();
        let extensions = home.path().join(".vscode").join("extensions");
        let server = executable("Microsoft.CodeAnalysis.LanguageServer");
        for version in ["2.9.1-win32-x64", "2.10.0-win32-x64", "2.10.0.1-linux-x64"] {
            touch(
                &extensions
                    .join(format!("ms-dotnettools.csharp-{version}"))
                    .join(".roslyn")
                    .join(&server),
            );
        }
        touch(
            &extensions
                .join("ms-dotnettools.csharp-next")
                .join(".roslyn")
                .join(&server),
        );
        touch(
            &extensions
                .join("ms-dotnettools.csdevkit-99.0.0")
                .join(".roslyn")
                .join(&server),
        );

        let places = Places {
            path: vec![],
            home: Some(home.path().to_path_buf()),
        };
        let found = find("csharp", &places, Path::new("logs"), 42).unwrap();
        assert_eq!(
            found.program,
            extensions
                .join("ms-dotnettools.csharp-2.10.0.1-linux-x64")
                .join(".roslyn")
                .join(&server)
        );
        assert!(found.arguments.contains(&OsString::from("--stdio")));
        assert!(found.arguments.contains(&OsString::from("42")));
    }

    #[test]
    fn the_tool_on_the_path_comes_first() {
        let home = tempfile::tempdir().unwrap();
        let bin = tempfile::tempdir().unwrap();
        let tool = bin.path().join(executable("roslyn-language-server"));
        touch(&tool);
        touch(
            &home
                .path()
                .join(".vscode/extensions/ms-dotnettools.csharp-1.0.0/.roslyn")
                .join(executable("Microsoft.CodeAnalysis.LanguageServer")),
        );
        let places = Places {
            path: vec![bin.path().to_path_buf()],
            home: Some(home.path().to_path_buf()),
        };
        assert_eq!(
            find("csharp", &places, Path::new("logs"), 1)
                .unwrap()
                .program,
            tool
        );
    }

    #[test]
    fn nothing_is_found_without_a_server() {
        let home = tempfile::tempdir().unwrap();
        let places = Places {
            path: vec![],
            home: Some(home.path().to_path_buf()),
        };
        assert_eq!(find("csharp", &places, Path::new("logs"), 1), None);
        assert_eq!(find("plaintext", &places, Path::new("logs"), 1), None);
    }
}
