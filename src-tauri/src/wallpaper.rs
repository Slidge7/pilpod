use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use base64::Engine;
use tauri::path::BaseDirectory;
use tauri::Manager;

/// Appearance folders that live under `wallpapers/`.
const MODES: [&str; 2] = ["light", "dark"];

/// Image extensions we treat as wallpapers. Kept generous so new files just work.
const IMAGE_EXTS: [&str; 6] = ["jpg", "jpeg", "png", "webp", "bmp", "gif"];

fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        _ => "application/octet-stream",
    }
}

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .map(|ext| IMAGE_EXTS.contains(&ext.as_str()))
        .unwrap_or(false)
}

fn read_image_as_data_url(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mime = mime_for(path);
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

/// Locate the bundled `wallpapers/` directory.
///
/// In a packaged build this lives in the resource dir. In `tauri dev` the
/// resource dir may not contain it, so we fall back to the source tree via
/// `CARGO_MANIFEST_DIR`. Nothing here is hardcoded to specific image names.
fn wallpapers_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(p) = app.path().resolve("wallpapers", BaseDirectory::Resource) {
        if p.is_dir() {
            return Some(p);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wallpapers");
    if dev.is_dir() {
        return Some(dev);
    }
    None
}

/// Read the image file names present in one mode folder.
fn names_in_mode(root: &Path, mode: &str) -> BTreeSet<String> {
    let dir = root.join(mode);
    let mut out = BTreeSet::new();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && is_image(&path) {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                out.insert(name.to_string());
            }
        }
    }
    out
}

/// List available wallpapers: file names that exist in **both** the light and
/// dark folders, sorted alphabetically. The name is the pairing key used by
/// `read_wallpaper`.
#[tauri::command]
pub fn list_wallpapers(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let Some(root) = wallpapers_root(&app) else {
        return Ok(Vec::new());
    };
    let light = names_in_mode(&root, "light");
    let dark = names_in_mode(&root, "dark");
    // Only pairs that exist in both modes are usable.
    Ok(light.intersection(&dark).cloned().collect())
}

/// Read a single bundled wallpaper as a data URL.
///
/// `mode` is "light" or "dark"; `name` is the paired file name returned by
/// `list_wallpapers`. Returns `None` if the file is missing.
#[tauri::command]
pub fn read_wallpaper(
    app: tauri::AppHandle,
    mode: String,
    name: String,
) -> Result<Option<String>, String> {
    if !MODES.contains(&mode.as_str()) {
        return Err(format!("invalid mode: {mode}"));
    }
    // Guard against path traversal — `name` must be a bare file name.
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("invalid wallpaper name".to_string());
    }

    let Some(root) = wallpapers_root(&app) else {
        return Ok(None);
    };
    let path = root.join(&mode).join(&name);
    if !path.is_file() {
        return Ok(None);
    }
    Ok(Some(read_image_as_data_url(&path)?))
}

/// List available bundled 360° equirectangular panoramas in `wallpapers/360/`,
/// sorted alphabetically.
#[tauri::command]
pub fn list_wallpapers_360(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let Some(root) = wallpapers_root(&app) else {
        return Ok(Vec::new());
    };
    Ok(names_in_mode(&root, "360").into_iter().collect())
}

/// Read a single bundled 360° equirectangular panorama as a data URL.
///
/// `name` must be a bare file name returned by `list_wallpapers_360`.
/// Returns `None` if the file is missing.
#[tauri::command]
pub fn read_wallpaper_360(
    app: tauri::AppHandle,
    name: String,
) -> Result<Option<String>, String> {
    // Guard against path traversal — `name` must be a bare file name.
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("invalid wallpaper name".to_string());
    }

    let Some(root) = wallpapers_root(&app) else {
        return Ok(None);
    };
    let path = root.join("360").join(&name);
    if !path.is_file() || !is_image(&path) {
        return Ok(None);
    }
    Ok(Some(read_image_as_data_url(&path)?))
}

// ── Custom (user-supplied) wallpapers ───────────────────────────────────────
//
// Unlike the bundled set, a custom wallpaper is a single image the user picks
// from their own machine. There is no light/dark pairing: the same file is used
// for both appearance modes. The frontend obtains absolute paths through the
// OS file/folder picker (`tauri-plugin-dialog`) and stores them locally; these
// commands turn those paths into displayable data URLs.

/// Reject absurdly large files so a mistaken pick can't exhaust memory when we
/// base64-encode the image into a data URL (~33% overhead on top of the bytes).
const MAX_CUSTOM_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

/// List image files directly inside `dir` (non-recursive), returned as absolute
/// paths sorted alphabetically. Used when the user points at a folder of images.
#[tauri::command]
pub fn list_folder_images(dir: String) -> Result<Vec<String>, String> {
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        return Err("not a directory".to_string());
    }
    let entries = std::fs::read_dir(&root).map_err(|e| e.to_string())?;
    let mut out: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && is_image(&path) {
            if let Some(s) = path.to_str() {
                out.push(s.to_string());
            }
        }
    }
    out.sort();
    Ok(out)
}

/// Read a single user-chosen image (any absolute path) as a data URL. Returns
/// `None` if the file no longer exists (e.g. it was moved or deleted after being
/// added). Non-image extensions and oversized files are rejected.
#[tauri::command]
pub fn read_image_file(path: String) -> Result<Option<String>, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Ok(None);
    }
    if !is_image(&p) {
        return Err("unsupported image type".to_string());
    }
    if let Ok(meta) = std::fs::metadata(&p) {
        if meta.len() > MAX_CUSTOM_IMAGE_BYTES {
            return Err("image too large".to_string());
        }
    }
    Ok(Some(read_image_as_data_url(&p)?))
}

// ── Space images through the asset protocol ─────────────────────────────────
//
// The Space skybox needs large images (a 4096×2048 panorama is several MB). Sending
// them as base64 data URLs over IPC costs a copy in Rust, ~33% more bytes, a huge JS
// string and a second decode. Instead the webview loads the file itself through the
// asset protocol (`convertFileSrc`), which streams the bytes. This command checks the
// request exactly like the read_* commands above, allows only that one file in the
// asset protocol scope, and returns its path.

/// Resolve a Space image and allow the webview to load it through the asset protocol.
///
/// `source` is "wallpaper" (bundled pair, needs `mode`), "wallpaper360" (bundled
/// panorama) or "custom" (`name` is an absolute path the user picked). Returns `None`
/// if the file is missing.
#[tauri::command]
pub fn space_image_path(
    app: tauri::AppHandle,
    source: String,
    mode: Option<String>,
    name: String,
) -> Result<Option<String>, String> {
    let bare = |name: &str| -> Result<(), String> {
        // Guard against path traversal — bundled names must be bare file names.
        if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
            return Err("invalid wallpaper name".to_string());
        }
        Ok(())
    };
    let path = match source.as_str() {
        "wallpaper" => {
            let mode = mode.unwrap_or_default();
            if !MODES.contains(&mode.as_str()) {
                return Err(format!("invalid mode: {mode}"));
            }
            bare(&name)?;
            let Some(root) = wallpapers_root(&app) else {
                return Ok(None);
            };
            root.join(&mode).join(&name)
        }
        "wallpaper360" => {
            bare(&name)?;
            let Some(root) = wallpapers_root(&app) else {
                return Ok(None);
            };
            root.join("360").join(&name)
        }
        "custom" => PathBuf::from(&name),
        other => return Err(format!("invalid source: {other}")),
    };
    if !path.is_file() {
        return Ok(None);
    }
    if !is_image(&path) {
        return Err("unsupported image type".to_string());
    }
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > MAX_CUSTOM_IMAGE_BYTES {
            return Err("image too large".to_string());
        }
    }
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(path.to_str().map(str::to_string))
}
