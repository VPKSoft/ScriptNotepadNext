//! `scriptnotepad-import`: copies the data of the old ScriptNotepad to ScriptNotepad Next.

use std::path::PathBuf;
use std::process::ExitCode;

use scriptnotepad_import::{run, Options};

/// The same as `identifier` in `src-tauri/tauri.conf.json`.
const IDENTIFIER: &str = "net.vpksoft.scriptnotepadnext";
/// The same as in the new program.
const DATA_DIR_VARIABLE: &str = "SCRIPTNOTEPAD_DATA_DIR";

const HELP: &str =
    "Copies the tabs, closed tabs, recent files, search history, code snippets and some settings
of the old ScriptNotepad to ScriptNotepad Next. The old data is only read.

Close both programs first.

Usage: scriptnotepad-import [options]

  --from <folder>  The folder of the old program. Default: the local app data folder\\ScriptNotepad
  --to <folder>    The data folder of the new program. Default: the one the program uses, or
                   SCRIPTNOTEPAD_DATA_DIR if it is set; then the settings are in it too
  --dry-run        Reads the old data and reports, but writes nothing
  --again          Imports even if it has been done before. The sessions are added again
  --version        Shows the version
  --help           Shows this";

fn main() -> ExitCode {
    let mut from = None;
    let mut to = None;
    let (mut dry_run, mut again) = (false, false);
    let mut arguments = std::env::args_os().skip(1);
    while let Some(argument) = arguments.next() {
        match argument.to_str() {
            Some("--from") => from = arguments.next().map(PathBuf::from),
            Some("--to") => to = arguments.next().map(PathBuf::from),
            Some("--dry-run") => dry_run = true,
            Some("--again") => again = true,
            Some("--version" | "-V") => {
                println!("scriptnotepad-import {}", env!("CARGO_PKG_VERSION"));
                return ExitCode::SUCCESS;
            }
            Some("--help" | "-h" | "/?") => {
                println!("{HELP}");
                return ExitCode::SUCCESS;
            }
            _ => {
                eprintln!("Unknown argument {}\n\n{HELP}", argument.to_string_lossy());
                return ExitCode::FAILURE;
            }
        }
    }

    let local = dirs::data_local_dir().unwrap_or_default();
    let old = from.unwrap_or_else(|| local.join("ScriptNotepad"));
    // As in the new program: a data folder of its own keeps the settings too.
    let chosen = to.or_else(|| std::env::var_os(DATA_DIR_VARIABLE).map(PathBuf::from));
    let (data, config) = match chosen {
        Some(folder) => (folder.clone(), folder.join("config.json")),
        None => {
            let config = dirs::config_dir().unwrap_or_default();
            (
                local.join(IDENTIFIER),
                config.join(IDENTIFIER).join("config.json"),
            )
        }
    };
    if old_program_running() && !dry_run {
        eprintln!(
            "Close the old ScriptNotepad first, so that its latest changes are in the database."
        );
        return ExitCode::FAILURE;
    }
    let options = Options {
        old,
        data,
        config,
        dry_run,
        again,
    };
    match run(&options) {
        Ok(report) => {
            print!("{report}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(windows)]
fn old_program_running() -> bool {
    let output = std::process::Command::new("tasklist")
        .args(["/FI", "IMAGENAME eq ScriptNotepad.exe", "/NH"])
        .output();
    output.is_ok_and(|output| String::from_utf8_lossy(&output.stdout).contains("ScriptNotepad.exe"))
}

#[cfg(not(windows))]
fn old_program_running() -> bool {
    false
}
