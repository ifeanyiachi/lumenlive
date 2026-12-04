#![expect(clippy::needless_pass_by_value)]

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};

/// Folder name (under the app data dir) that holds copied media files.
/// `pub(crate)` so the schedule-bundle importer can extract packaged media into
/// the very same managed library.
pub(crate) const LIBRARY_DIR: &str = "media-library";

/// Folder name (under the app data dir) that holds generated media thumbnails.
/// Pure cache: every file in it can be regenerated from its source.
const THUMB_DIR: &str = "thumb-cache";

/// Event emitted once per file while `copy_media_to_library` runs, so the
/// import progress bar advances per file instead of jumping at the end.
const IMPORT_PROGRESS_EVENT: &str = "media-import-progress";

/// Build a collision-free destination path inside `dir` for a file whose
/// original name is `original_name`. Uses a millisecond timestamp plus the
/// batch index for uniqueness, then bumps a counter if the (extremely
/// unlikely) path already exists on disk.
pub(crate) fn unique_dest(dir: &Path, original_name: &str, index: usize) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let mut counter = 0u32;
    loop {
        let suffix = if counter == 0 {
            String::new()
        } else {
            format!("-{counter}")
        };
        let candidate = dir.join(format!("{stamp}-{index}{suffix}-{original_name}"));
        if !candidate.exists() {
            return candidate;
        }
        counter += 1;
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFileInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub media_type: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"];
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "webm", "mov", "avi", "mkv"];
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "flac", "aac", "m4a", "wma"];

pub(crate) fn classify_media(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    let ext_ref: &str = &ext;
    if IMAGE_EXTENSIONS.contains(&ext_ref) {
        Some("image")
    } else if VIDEO_EXTENSIONS.contains(&ext_ref) {
        Some("video")
    } else if AUDIO_EXTENSIONS.contains(&ext_ref) {
        Some("audio")
    } else {
        None
    }
}

/// Probe the given paths (type, size, image dimensions). Runs on a blocking
/// worker: a synchronous command runs on the main thread and freezes the window
/// while a large batch is probed.
#[tauri::command]
pub async fn import_media_files(paths: Vec<String>) -> Result<Vec<MediaFileInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || probe_media_files(&paths))
        .await
        .map_err(|e| e.to_string())?
}

fn probe_media_files(paths: &[String]) -> Result<Vec<MediaFileInfo>, String> {
    let mut results = Vec::new();

    for path_str in paths {
        let path = Path::new(path_str);
        if !path.exists() {
            continue;
        }

        let Some(media_type) = classify_media(path) else {
            continue;
        };

        let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        let (width, height) = if media_type == "image" {
            match image::image_dimensions(path) {
                Ok((w, h)) => (Some(w), Some(h)),
                Err(_) => (None, None),
            }
        } else {
            (None, None)
        };

        results.push(MediaFileInfo {
            path: path_str.clone(),
            name,
            size: metadata.len(),
            media_type: media_type.to_string(),
            width,
            height,
        });
    }

    Ok(results)
}

/// Copy imported files into the app-managed media library folder and return
/// their new (managed) paths plus metadata. Each file is stored under a
/// UUID-prefixed name so two sources named `logo.png` never collide. Files are
/// classified/validated exactly like `import_media_files`; unsupported or
/// missing paths are skipped. A single failed copy aborts with an error rather
/// than silently dropping the file.
///
/// Copies run on a blocking worker (not the main thread), and an
/// [`IMPORT_PROGRESS_EVENT`] `{ current, total }` is emitted after each file.
#[tauri::command]
pub async fn copy_media_to_library(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<Vec<MediaFileInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || copy_into_library(&app, &paths))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Clone, Serialize)]
struct ImportProgress {
    current: usize,
    total: usize,
}

fn copy_into_library(
    app: &tauri::AppHandle,
    paths: &[String],
) -> Result<Vec<MediaFileInfo>, String> {
    let total = paths.len();
    let report = |current: usize| {
        let _ = app.emit(IMPORT_PROGRESS_EVENT, ImportProgress { current, total });
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?
        .join(LIBRARY_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create library dir: {e}"))?;

    let mut results = Vec::new();

    for (index, path_str) in paths.iter().enumerate() {
        let src = Path::new(path_str);
        if !src.exists() {
            report(index + 1);
            continue;
        }

        let Some(media_type) = classify_media(src) else {
            report(index + 1);
            continue;
        };

        let original_name = src
            .file_name().map_or_else(|| "file".to_string(), |n| n.to_string_lossy().to_string());

        let dest = unique_dest(&dir, &original_name, index);

        std::fs::copy(src, &dest)
            .map_err(|e| format!("Failed to copy '{original_name}': {e}"))?;

        let size = std::fs::metadata(&dest).map_or(0, |m| m.len());

        let (width, height) = if media_type == "image" {
            match image::image_dimensions(&dest) {
                Ok((w, h)) => (Some(w), Some(h)),
                Err(_) => (None, None),
            }
        } else {
            (None, None)
        };

        results.push(MediaFileInfo {
            path: dest.to_string_lossy().to_string(),
            name: original_name,
            size,
            media_type: media_type.to_string(),
            width,
            height,
        });
        report(index + 1);
    }

    Ok(results)
}

/// Persist raw media bytes (base64-encoded) into the app-managed media library.
///
/// Used when the source isn't a file on disk — e.g. an image extracted from a
/// `.pptx` archive during presentation import. `file_name` supplies the
/// extension used for classification/dimensions and the stored name. Behaves
/// like [`copy_media_to_library`] otherwise: writes under a collision-free name
/// and returns the managed path plus metadata. Unsupported extensions are
/// rejected with an error rather than silently skipped, since the caller passed
/// exactly one file expecting it to be stored.
#[tauri::command]
pub fn save_media_bytes(
    app: tauri::AppHandle,
    file_name: String,
    data_base64: String,
) -> Result<MediaFileInfo, String> {
    let name_path = Path::new(&file_name);
    let Some(media_type) = classify_media(name_path) else {
        return Err(format!("Unsupported media type: {file_name}"));
    };

    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("Failed to decode media bytes: {e}"))?;

    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?
        .join(LIBRARY_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create library dir: {e}"))?;

    let original_name = name_path
        .file_name().map_or_else(|| "file".to_string(), |n| n.to_string_lossy().to_string());

    let dest = unique_dest(&dir, &original_name, 0);
    std::fs::write(&dest, &bytes).map_err(|e| format!("Failed to write '{original_name}': {e}"))?;

    let size = std::fs::metadata(&dest).map_or(0, |m| m.len());
    let (width, height) = if media_type == "image" {
        match image::image_dimensions(&dest) {
            Ok((w, h)) => (Some(w), Some(h)),
            Err(_) => (None, None),
        }
    } else {
        (None, None)
    };

    Ok(MediaFileInfo {
        path: dest.to_string_lossy().to_string(),
        name: original_name,
        size,
        media_type: media_type.to_string(),
        width,
        height,
    })
}

/// Content key for a source file's thumbnail: its path, modification time and
/// size, plus the requested size. A replaced or edited file gets a new key (and
/// so a fresh thumbnail) without any explicit invalidation.
fn thumbnail_key(source: &Path, max_size: u32) -> Result<String, String> {
    let meta = std::fs::metadata(source)
        .map_err(|e| format!("Failed to read '{}': {e}", source.display()))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    let mut hasher = Sha256::new();
    hasher.update(format!(
        "{}|{mtime}|{}|{max_size}",
        source.display(),
        meta.len()
    ));
    Ok(hasher
        .finalize()
        .iter()
        .fold(String::with_capacity(64), |mut hex, b| {
            let _ = write!(hex, "{b:02x}");
            hex
        }))
}

fn thumb_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?
        .join(THUMB_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create thumbnail dir: {e}"))?;
    Ok(dir)
}

/// A cached thumbnail for `key`, in whichever format it was written.
fn existing_thumb(dir: &Path, key: &str) -> Option<PathBuf> {
    ["jpg", "png"]
        .iter()
        .map(|ext| dir.join(format!("{key}.{ext}")))
        .find(|p| p.exists())
}

/// Path to a small on-disk thumbnail of an image, generating it on first use.
///
/// Library tiles used to load the full original into an `<img>`: a 24 MP photo
/// decodes to ~96 MB of bitmap for a 160 px tile, on the webview's main thread.
/// This decodes once, off the async runtime, and writes a JPEG (PNG when the
/// image has transparency, so it isn't flattened onto black) to the thumbnail
/// cache. Later calls for an unchanged file return the cached path.
#[tauri::command]
pub async fn generate_image_thumbnail(
    app: tauri::AppHandle,
    path: String,
    max_size: u32,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = Path::new(&path);
        let key = thumbnail_key(source, max_size)?;
        let dir = thumb_dir(&app)?;
        if let Some(found) = existing_thumb(&dir, &key) {
            return Ok(found.to_string_lossy().to_string());
        }
        let img = image::open(source).map_err(|e| format!("Failed to open image: {e}"))?;
        let thumb = img.thumbnail(max_size, max_size);
        let dest = if thumb.color().has_alpha() {
            let dest = dir.join(format!("{key}.png"));
            thumb
                .save_with_format(&dest, image::ImageFormat::Png)
                .map_err(|e| format!("Failed to write thumbnail: {e}"))?;
            dest
        } else {
            let dest = dir.join(format!("{key}.jpg"));
            let mut buf = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 80)
                .encode_image(&thumb.to_rgb8())
                .map_err(|e| format!("Failed to encode thumbnail: {e}"))?;
            std::fs::write(&dest, &buf).map_err(|e| format!("Failed to write thumbnail: {e}"))?;
            dest
        };
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Store a thumbnail the webview produced (a video frame grabbed onto a canvas;
/// the backend has no video decoder) in the thumbnail cache, keyed by the source
/// file exactly like [`generate_image_thumbnail`]. `data_base64` is the encoded
/// JPEG without a `data:` prefix. Returns the cached path.
#[tauri::command]
pub async fn store_media_thumbnail(
    app: tauri::AppHandle,
    path: String,
    max_size: u32,
    data_base64: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let key = thumbnail_key(Path::new(&path), max_size)?;
        let bytes = STANDARD
            .decode(data_base64.as_bytes())
            .map_err(|e| format!("Failed to decode thumbnail: {e}"))?;
        let dest = thumb_dir(&app)?.join(format!("{key}.jpg"));
        std::fs::write(&dest, &bytes).map_err(|e| format!("Failed to write thumbnail: {e}"))?;
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
