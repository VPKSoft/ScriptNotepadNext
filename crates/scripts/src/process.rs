//! Runs external programs with a time limit and a way to stop them.

use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::{Failure, FailureKind, ScriptError};

const POLL: Duration = Duration::from_millis(20);
/// The most of the error output shown to the user.
const ERROR_LENGTH: usize = 4000;

/// A command without a console window, which would flash on Windows.
fn command(program: &str) -> Command {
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
fn wait(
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

/// The tab whose text a command script changes; the script gets these in environment variables.
#[derive(Debug, Clone, Copy, Default)]
pub struct Tab<'a> {
    /// The path of the tab's file, if it has one.
    pub file: Option<&'a str>,
    /// The tab's line ending: "lf", "crlf" or "cr".
    pub eol: &'a str,
    /// The language of the tab in the editor, for example "plaintext".
    pub language: &'a str,
}

/// Replaces `{script}` and `{file}` in the arguments.
fn expand(part: &str, script: &Path, file: Option<&str>) -> String {
    part.replace("{script}", &script.to_string_lossy())
        .replace("{file}", file.unwrap_or(""))
}

/// The errors of a script in the form `path(line,column): error message` that .NET and MSBuild use,
/// without repeats.
fn compile_errors(output: &str, script: &Path) -> Vec<ScriptError> {
    let Some(name) = script.file_name().map(|name| name.to_string_lossy()) else {
        return Vec::new();
    };
    let mut errors: Vec<ScriptError> = Vec::new();
    for line in output.lines() {
        let Some(at) = line.find(&format!("{name}(")) else {
            continue;
        };
        let rest = &line[at + name.len() + 1..];
        let Some((position, message)) = rest.split_once("): ") else {
            continue;
        };
        let Some((row, column)) = position.split_once(',') else {
            continue;
        };
        let (Ok(row), Ok(column)) = (row.trim().parse(), column.trim().parse()) else {
            continue;
        };
        let Some(message) = message.strip_prefix("error ") else {
            continue;
        };
        // The project of the script that .NET adds to the end of the line.
        let message = match message.rfind(" [") {
            Some(end) if message.ends_with(']') => &message[..end],
            _ => message,
        };
        let error = ScriptError {
            line: row,
            column,
            message: message.trim().to_string(),
        };
        if !errors.contains(&error) {
            errors.push(error);
        }
    }
    errors
}

/// Runs a command script: the text goes to its standard input, and its standard output is the result.
pub fn run_command(
    parts: &[String],
    script: &Path,
    tab: &Tab,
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
    let program = expand(program, script, tab.file);
    let mut command = command(&program);
    command
        .args(arguments.iter().map(|part| expand(part, script, tab.file)))
        .env("SCRIPTNOTEPAD_FILE", tab.file.unwrap_or(""))
        .env("SCRIPTNOTEPAD_EOL", tab.eol)
        .env("SCRIPTNOTEPAD_LANGUAGE", tab.language)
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
                format!("The program {program} wasn't found. Install it, or change the @command line of the script."),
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
        // Some programs, such as `dotnet run`, write their errors to the standard output.
        let errors = String::from_utf8_lossy(&errors);
        let output = String::from_utf8_lossy(&output);
        let compiled = compile_errors(&format!("{errors}\n{output}"), script);
        if let Some(first) = compiled.first() {
            return Err(Failure {
                errors: compiled.clone(),
                ..Failure::new(FailureKind::Compile, first.message.clone())
            });
        }
        let errors = [errors.trim(), output.trim()]
            .into_iter()
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let errors: String = errors.chars().take(ERROR_LENGTH).collect();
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotnet_errors_are_read() {
        let output =
            "C:\\s\\Sort.cs(3,9): error CS1525: Invalid expression term ';' [C:\\t\\Sort.csproj]\n\
            C:\\s\\Sort.cs(3,9): error CS1525: Invalid expression term ';' [C:\\t\\Sort.csproj]\n\
            C:\\s\\Sort.cs(4,1): warning CS0168: unused\n\
            Other.cs(1,1): error CS1: not this one\n\
            The build failed. Fix the build errors and run again.";
        let errors = compile_errors(output, Path::new("/x/Sort.cs"));
        assert_eq!(
            errors,
            [ScriptError {
                line: 3,
                column: 9,
                message: "CS1525: Invalid expression term ';'".into()
            }]
        );
    }
}
