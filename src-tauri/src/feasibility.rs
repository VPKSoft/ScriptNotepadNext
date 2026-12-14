//! Commands of the temporary feasibility test page. Removed after phase 0.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;

static STARTED: OnceLock<Instant> = OnceLock::new();

/// Call first in `main`, so `bench_uptime` is counted from the start of the process.
pub fn mark_start() {
    STARTED.get_or_init(Instant::now);
}

/// Returns the milliseconds since the process started.
#[tauri::command]
pub fn bench_uptime() -> f64 {
    STARTED.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

/// The contents last received from the frontend.
#[derive(Default)]
pub struct BenchBuffer(Mutex<Vec<u8>>);

/// The file the results are written to. If it is set, the test starts automatically.
fn report_path() -> Option<PathBuf> {
    std::env::var_os("FEASIBILITY_REPORT").map(PathBuf::from)
}

#[tauri::command]
pub fn bench_autorun() -> bool {
    report_path().is_some()
}

#[tauri::command(async)]
pub fn bench_receive_raw(
    request: Request<'_>,
    buffer: State<'_, BenchBuffer>,
) -> Result<usize, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw body".into());
    };
    let mut target = buffer.0.lock().map_err(|e| e.to_string())?;
    target.clear();
    target.extend_from_slice(bytes);
    Ok(target.len())
}

#[tauri::command(async)]
pub fn bench_receive_json(text: String) -> usize {
    text.len()
}

#[tauri::command(async)]
pub fn bench_send_raw(buffer: State<'_, BenchBuffer>) -> Result<Response, String> {
    let bytes = buffer.0.lock().map_err(|e| e.to_string())?.clone();
    Ok(Response::new(bytes))
}

/// Writes the buffer as the real editor will: temporary file, flush, rename.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = path.with_extension("tmp");
    let mut file = File::create(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, path)
}

/// Returns the duration of one atomic write in milliseconds.
#[tauri::command(async)]
pub fn bench_write_atomic(buffer: State<'_, BenchBuffer>) -> Result<f64, String> {
    let bytes = buffer.0.lock().map_err(|e| e.to_string())?;
    let path = std::env::temp_dir().join(format!("scriptnotepad-bench-{}.txt", std::process::id()));
    // The file exists already in the normal case, so measure replacing it.
    fs::write(&path, b"old").map_err(|e| e.to_string())?;
    let start = Instant::now();
    let result = write_atomic(&path, &bytes);
    let elapsed = start.elapsed().as_secs_f64() * 1000.0;
    let _ = fs::remove_file(&path);
    result.map(|()| elapsed).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn bench_report(results: serde_json::Value) -> Result<(), String> {
    let Some(path) = report_path() else {
        return Ok(());
    };
    let json = serde_json::to_string_pretty(&results).map_err(|e| e.to_string())?;
    write_atomic(&path, json.as_bytes()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_the_file_and_leaves_no_temporary_file() {
        let path =
            std::env::temp_dir().join(format!("scriptnotepad-test-{}.txt", std::process::id()));
        fs::write(&path, "old").unwrap();
        write_atomic(&path, "uusi ä😀".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "uusi ä😀");
        assert!(!path.with_extension("tmp").exists());
        fs::remove_file(&path).unwrap();
    }
}
