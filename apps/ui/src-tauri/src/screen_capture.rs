//! Desktop screenshot for the voice assistant (`captureScreen`).
//!
//! The app owns the capture because it runs on the screen the user is looking at; the voice agent's
//! daemon may run elsewhere. macOS attributes the Screen Recording permission to this app.

use serde::Serialize;
use std::path::{Path, PathBuf};

/// Long edge of the saved image: enough to read UI text, small enough for a model image input.
#[cfg(target_os = "macos")]
const MAX_EDGE_PX: u32 = 1600;
const KEEP_CAPTURES: usize = 20;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCapture {
    path: String,
    base64_png: String,
    width: u32,
    height: u32,
    size_bytes: u64,
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

#[tauri::command]
pub async fn desktop_capture_screen(app: tauri::AppHandle) -> Result<ScreenCapture, String> {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let dir = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join("screenshots");
        tauri::async_runtime::spawn_blocking(move || capture_macos(&dir))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("screen_capture_unsupported".to_string())
    }
}

#[cfg(target_os = "macos")]
fn capture_macos(dir: &Path) -> Result<ScreenCapture, String> {
    use std::process::Command;

    // Without the permission macOS silently returns only the wallpaper, so check first. The request
    // shows the system prompt (or opens Settings) once; the user retries after granting it.
    if !unsafe { CGPreflightScreenCaptureAccess() } {
        unsafe { CGRequestScreenCaptureAccess() };
        return Err("screen_permission_required".to_string());
    }

    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    prune_captures(dir, KEEP_CAPTURES - 1);
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("screen-{millis}.png"));

    let status = Command::new("/usr/sbin/screencapture")
        .args(["-x", "-t", "png"])
        .arg(&path)
        .status()
        .map_err(|error| error.to_string())?;
    if !status.success() || !path.exists() {
        return Err("screen_capture_failed".to_string());
    }
    // Retina captures are ~2x the logical size; shrink in place (best-effort).
    let _ = Command::new("/usr/bin/sips")
        .args(["-Z", &MAX_EDGE_PX.to_string()])
        .arg(&path)
        .output();

    let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
    let (width, height) = png_dimensions(&bytes).ok_or_else(|| "screen_capture_failed".to_string())?;
    Ok(ScreenCapture {
        path: path.to_string_lossy().into_owned(),
        size_bytes: bytes.len() as u64,
        base64_png: encode_base64(&bytes),
        width,
        height,
    })
}

/// Deletes the oldest `screen-*.png` captures so at most `keep` remain.
fn prune_captures(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut captures: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("screen-") && name.ends_with(".png"))
        })
        .collect();
    if captures.len() <= keep {
        return;
    }
    // Names embed the capture time in milliseconds, so name order is age order.
    captures.sort();
    let excess = captures.len() - keep;
    for path in captures.into_iter().take(excess) {
        let _ = std::fs::remove_file(path);
    }
}

fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.len() < 24 || bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    Some((width, height))
}

fn encode_base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_base64_with_padding() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn reads_png_dimensions_from_the_header() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&1600u32.to_be_bytes());
        png.extend_from_slice(&1000u32.to_be_bytes());
        assert_eq!(png_dimensions(&png), Some((1600, 1000)));
        assert_eq!(png_dimensions(b"not a png at all, really"), None);
    }

    #[test]
    fn prunes_the_oldest_captures_only() {
        let dir = tempfile::tempdir().unwrap();
        for millis in [100, 300, 200] {
            std::fs::write(dir.path().join(format!("screen-{millis}.png")), b"x").unwrap();
        }
        std::fs::write(dir.path().join("keep.txt"), b"x").unwrap();

        prune_captures(dir.path(), 2);

        let mut left: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["keep.txt", "screen-200.png", "screen-300.png"]);
    }
}
