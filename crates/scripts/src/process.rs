//! Runs external programs with a time limit and a way to stop them.

use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::{Failure, FailureKind};

const POLL: Duration = Duration::from_millis(20);
/// The most of the error output shown to the user.
const ERROR_LENGTH: usize = 4000;

/// A command without a console window, which would flash on Windows.
pub(crate) fn command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Waits until the process ends, it is cancelled, or the time runs out. Kills it in the last two cases.
pub(crate) fn wait(
    child: &mut Child,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<std::process::ExitStatus, Failure> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => return Err(Failure::new(FailureKind::Runtime, error.to_string())),
        }
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(
                Failure::new(FailureKind::Cancelled, "The script was stopped")
                    .translated("scriptStopped", []),
            );
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            let message = format!(
                "The script didn't finish in {} seconds, so it was stopped",
                timeout.as_secs()
            );
            return Err(Failure::new(FailureKind::Timeout, message).translated(
                "scriptTimeout",
                [("seconds", timeout.as_secs().to_string())],
            ));
        }
        thread::sleep(POLL);
    }
}

/// Replaces `{script}` and `{file}` in the arguments.
fn expand(part: &str, script: &Path, file: Option<&str>) -> String {
    part.replace("{script}", &script.to_string_lossy())
        .replace("{file}", file.unwrap_or(""))
}

/// Runs a command script: the text goes to its standard input, and its standard output is the result.
pub fn run_command(
    parts: &[String],
    script: &Path,
    file: Option<&str>,
    text: &str,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<String, Failure> {
    let Some((program, arguments)) = parts.split_first() else {
        return Err(
            Failure::new(FailureKind::Start, "The script has no command")
                .translated("scriptNoCommand", []),
        );
    };
    let program = expand(program, script, file);
    let mut command = command(&program);
    command
        .args(arguments.iter().map(|part| expand(part, script, file)))
        .env("SCRIPTNOTEPAD_FILE", file.unwrap_or(""))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(folder) = script.parent() {
        command.current_dir(folder);
    }
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            Failure::new(
                FailureKind::Start,
                format!("The program {program} wasn't found. Install it, or change the command in the script's JSON file."),
            )
            .translated("programNotFound", [("program", program.clone())])
        } else {
            Failure::new(FailureKind::Start, format!("{program}: {error}"))
        }
    })?;

    // Writing and reading in their own threads, so that a full pipe can't stop the other side.
    let mut stdin = child.stdin.take().expect("piped");
    let input = text.as_bytes().to_vec();
    let writer = thread::spawn(move || {
        // The program may end without reading everything, which is its own business.
        let _ = stdin.write_all(&input);
    });
    let mut stdout = child.stdout.take().expect("piped");
    let reader = thread::spawn(move || {
        let mut output = Vec::new();
        let _ = stdout.read_to_end(&mut output);
        output
    });
    let mut stderr = child.stderr.take().expect("piped");
    let errors = thread::spawn(move || {
        let mut output = Vec::new();
        let _ = stderr.read_to_end(&mut output);
        output
    });

    let status = wait(&mut child, timeout, cancel)?;
    let _ = writer.join();
    let output = reader.join().unwrap_or_default();
    let errors = errors.join().unwrap_or_default();
    if !status.success() {
        let errors = String::from_utf8_lossy(&errors);
        let errors: String = errors.trim().chars().take(ERROR_LENGTH).collect();
        let code = status
            .code()
            .map_or_else(|| "a signal".into(), |code| code.to_string());
        let failure = if errors.is_empty() {
            Failure::new(
                FailureKind::Runtime,
                format!("The script ended with the exit code {code}"),
            )
            .translated("scriptExitCode", [("code", code)])
        } else {
            Failure::new(
                FailureKind::Runtime,
                format!("The script ended with the exit code {code}: {errors}"),
            )
            .translated("scriptExitCodeErrors", [("code", code), ("errors", errors)])
        };
        return Err(failure);
    }
    String::from_utf8(output).map_err(|_| {
        Failure::new(
            FailureKind::Runtime,
            "The output of the script isn't UTF-8, so the text wasn't changed",
        )
    })
}
