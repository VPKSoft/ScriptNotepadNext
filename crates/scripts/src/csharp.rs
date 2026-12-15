//! Runs C# scripts in a separate .NET process (`csharp-host/` in the repository).
//!
//! The host is started on the first C# script and kept for the next ones, because starting it and
//! compiling the first script takes about a second. It is stopped after some idle minutes, and
//! killed if a script takes too long or is cancelled.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::process::command;
use crate::{Failure, FailureKind, ScriptError};

/// The name of the host's executable without the extension.
pub const HOST_NAME: &str = "ScriptNotepadCSharpHost";
const STARTUP: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(20);
pub const IDLE: Duration = Duration::from_secs(5 * 60);
pub const DOWNLOAD: &str = "https://dotnet.microsoft.com/download/dotnet/10.0";

/// The host's executable in a folder, if it is there.
pub fn find_host(folder: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) {
        format!("{HOST_NAME}.exe")
    } else {
        HOST_NAME.into()
    };
    let path = folder.join(name);
    path.is_file().then_some(path)
}

#[derive(Serialize)]
struct Request<'a> {
    id: u64,
    code: &'a str,
    input: &'a str,
    text: &'a str,
}

#[derive(Deserialize)]
struct Response {
    #[serde(default)]
    ready: bool,
    #[serde(default)]
    id: u64,
    #[serde(default)]
    ok: bool,
    text: Option<String>,
    kind: Option<String>,
    message: Option<String>,
    #[serde(default)]
    errors: Vec<ScriptError>,
    line: Option<u32>,
}

struct Running {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    errors: Arc<Mutex<String>>,
    next_id: u64,
    last_used: Instant,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The C# host, started when needed.
pub struct CsharpHost {
    executable: Option<PathBuf>,
    running: Arc<Mutex<Option<Running>>>,
    idle: Duration,
}

impl CsharpHost {
    /// `executable` is `None` if the add-on isn't installed.
    pub fn new(executable: Option<PathBuf>, idle: Duration) -> Self {
        let host = Self {
            executable,
            running: Arc::default(),
            idle,
        };
        host.stop_when_idle();
        host
    }

    /// Whether the host process is running now.
    pub fn is_running(&self) -> bool {
        self.running
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }

    fn stop_when_idle(&self) {
        let running = Arc::downgrade(&self.running);
        let idle = self.idle;
        thread::spawn(move || loop {
            thread::sleep(idle.min(Duration::from_secs(30)) / 2);
            let Some(shared) = running.upgrade() else {
                return;
            };
            // A script is running if the lock is taken.
            let stopped = shared.try_lock().map(|mut host| {
                if host
                    .as_ref()
                    .is_some_and(|host| host.last_used.elapsed() >= idle)
                {
                    *host = None;
                }
            });
            drop(stopped);
        });
    }

    fn start(&self) -> Result<Running, Failure> {
        let Some(executable) = &self.executable else {
            let message =
                "The C# add-on isn't installed. Build it with \"npm run build-csharp-host\".";
            return Err(
                Failure::new(FailureKind::NoRuntime, message).translated("csharpHostMissing", [])
            );
        };
        let mut child = command(&executable.to_string_lossy())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| {
                Failure::new(
                    FailureKind::Start,
                    format!("{}: {error}", executable.display()),
                )
            })?;
        let stdin = child.stdin.take().expect("piped");
        let stdout = child.stdout.take().expect("piped");
        let (sender, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        let errors = Arc::new(Mutex::new(String::new()));
        let mut stderr = child.stderr.take().expect("piped");
        let collected = errors.clone();
        thread::spawn(move || {
            let mut buffer = [0; 4096];
            while let Ok(read) = stderr.read(&mut buffer) {
                if read == 0 {
                    break;
                }
                let mut errors = collected.lock().unwrap_or_else(PoisonError::into_inner);
                if errors.len() < 8000 {
                    errors.push_str(&String::from_utf8_lossy(&buffer[..read]));
                }
            }
        });
        let mut running = Running {
            child,
            stdin,
            lines,
            errors,
            next_id: 1,
            last_used: Instant::now(),
        };
        let never = AtomicBool::new(false);
        let ready = receive(&mut running, STARTUP, &never)?;
        if !ready.ready {
            return Err(Failure::new(
                FailureKind::Start,
                "The C# host didn't start correctly",
            ));
        }
        Ok(running)
    }

    /// Runs a script. `lines` gives it a list of lines instead of the whole text.
    pub fn run(
        &self,
        code: &str,
        lines: bool,
        text: &str,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<String, Failure> {
        let mut guard = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.is_none() {
            *guard = Some(self.start()?);
        }
        let running = guard.as_mut().expect("started above");
        let id = running.next_id;
        running.next_id += 1;
        let request = Request {
            id,
            code,
            input: if lines { "lines" } else { "text" },
            text,
        };
        let mut line = serde_json::to_string(&request).expect("a plain structure");
        line.push('\n');
        let written = running
            .stdin
            .write_all(line.as_bytes())
            .and_then(|()| running.stdin.flush());
        let result = match written {
            Ok(()) => receive(running, timeout, cancel),
            Err(_) => Err(stopped(running)),
        };
        running.last_used = Instant::now();
        let response = match result {
            Ok(response) if response.id == id => response,
            Ok(_) => Err(Failure::new(
                FailureKind::Start,
                "The C# host answered the wrong request",
            ))?,
            Err(failure) => {
                // After a timeout or a cancel the host may still be running the script.
                *guard = None;
                return Err(failure);
            }
        };
        if response.ok {
            return Ok(response.text.unwrap_or_default());
        }
        let kind = match response.kind.as_deref() {
            Some("compile") => FailureKind::Compile,
            Some("entry") => FailureKind::Entry,
            _ => FailureKind::Runtime,
        };
        // Roslyn's messages are in English, as Roslyn has no Finnish.
        Err(Failure {
            errors: response.errors,
            line: response.line,
            ..Failure::new(kind, response.message.unwrap_or_default())
        })
    }
}

fn stopped(running: &Running) -> Failure {
    // Give the error output a moment to arrive.
    thread::sleep(Duration::from_millis(200));
    let errors = running
        .errors
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .trim()
        .to_string();
    // The .NET launcher says this when the runtime is missing.
    if errors.contains(".NET") && (errors.contains("install") || errors.contains("Install")) {
        let message =
            format!("The C# scripts need the .NET 10 runtime. Download it from {DOWNLOAD}");
        return Failure::new(FailureKind::NoRuntime, message)
            .translated("dotnetMissing", [("url", DOWNLOAD.to_string())]);
    }
    if errors.is_empty() {
        Failure::new(FailureKind::Start, "The C# host stopped").translated("csharpHostStopped", [])
    } else {
        Failure::new(FailureKind::Start, format!("The C# host stopped: {errors}"))
            .translated("csharpHostStoppedErrors", [("errors", errors)])
    }
}

fn receive(
    running: &mut Running,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<Response, Failure> {
    let started = Instant::now();
    loop {
        match running.lines.recv_timeout(POLL) {
            Ok(line) => {
                return serde_json::from_str(&line).map_err(|error| {
                    Failure::new(FailureKind::Start, format!("The C# host answered: {error}"))
                });
            }
            Err(RecvTimeoutError::Disconnected) => return Err(stopped(running)),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(
                Failure::new(FailureKind::Cancelled, "The script was stopped")
                    .translated("scriptStopped", []),
            );
        }
        if started.elapsed() >= timeout {
            let message = format!(
                "The script didn't finish in {} seconds, so it was stopped",
                timeout.as_secs()
            );
            return Err(Failure::new(FailureKind::Timeout, message).translated(
                "scriptTimeout",
                [("seconds", timeout.as_secs().to_string())],
            ));
        }
    }
}
