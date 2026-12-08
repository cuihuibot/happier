use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Runtime, State, Window};

const MAIN_WINDOW_LABEL: &str = "main";

const VOICE_DIAGNOSTIC_LOG_FILE: &str = "voice-diagnostic.log";
const VOICE_DIAGNOSTIC_MAX_BYTES: u64 = 1_000_000;
const VOICE_DIAGNOSTIC_MAX_LINE_CHARS: usize = 600;

#[derive(Default)]
pub(crate) struct VoiceDiagnosticLogState(Mutex<()>);

fn sanitize_line(line: &str) -> String {
    line.chars()
        .map(|character| if character.is_control() { ' ' } else { character })
        .take(VOICE_DIAGNOSTIC_MAX_LINE_CHARS)
        .collect()
}

/// Appends one line; when the file is full it is moved to `.1` so the log stays bounded.
fn append_bounded_line(path: &Path, line: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::metadata(path).map(|meta| meta.len() >= VOICE_DIAGNOSTIC_MAX_BYTES).unwrap_or(false) {
        let _ = fs::rename(path, path.with_extension("log.1"));
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|value| value.as_millis()).unwrap_or(0);
    writeln!(file, "{now_ms} {}", sanitize_line(line))
}

fn voice_diagnostic_log_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_log_dir()
        .map(|dir| dir.join(VOICE_DIAGNOSTIC_LOG_FILE))
        .map_err(|error| error.to_string())
}

/// Voice runs in the main window's web view, which cannot be inspected in release builds. Its key steps are
/// recorded here (ids, states and timings only) so a stalled update can be traced afterwards.
#[tauri::command]
pub(crate) fn desktop_voice_diagnostic_log<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    state: State<'_, VoiceDiagnosticLogState>,
    line: String,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("voice_diagnostic_main_window_only".to_string());
    }
    let path = voice_diagnostic_log_path(&app)?;
    let _guard = state.0.lock().map_err(|_| "voice_diagnostic_state_poisoned".to_string())?;
    append_bounded_line(&path, &line).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_and_bounds_lines() {
        let long = format!("a\nb\t{}", "x".repeat(2_000));
        let sanitized = sanitize_line(&long);
        assert!(!sanitized.contains('\n'));
        assert_eq!(sanitized.chars().count(), VOICE_DIAGNOSTIC_MAX_LINE_CHARS);
    }

    #[test]
    fn rotates_a_full_log() {
        let dir = std::env::temp_dir().join(format!("voice-diag-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join(VOICE_DIAGNOSTIC_LOG_FILE);
        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, vec![b'x'; VOICE_DIAGNOSTIC_MAX_BYTES as usize]).unwrap();

        append_bounded_line(&path, "fresh").unwrap();

        assert!(fs::read_to_string(&path).unwrap().ends_with(" fresh\n"));
        assert_eq!(fs::metadata(path.with_extension("log.1")).unwrap().len(), VOICE_DIAGNOSTIC_MAX_BYTES);
        let _ = fs::remove_dir_all(&dir);
    }
}
