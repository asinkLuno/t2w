//! Fetching the Hy-MT2 GGUF from ModelScope and keeping it in memory.

use std::{
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

use resumable_download::{Expected, download, part_path};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{Engine, translator::Translator};

const REPO: &str = "Tencent-Hunyuan/Hy-MT2-1.8B-GGUF";
const REVISION: &str = "ef1d40b8b315575d30d1eb6579996130b8fc0bb2";
const FILE: &str = "Hy-MT2-1.8B-Q4_K_M.gguf";
const SIZE: u64 = 1_133_080_448;
const SHA256: &str = "dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699";

/// Error text `model_download` rejects with when it was cancelled; the
/// frontend hides it.
const CANCELLED: &str = "cancelled: download cancelled";

/// The running download task, if any. Aborting it cancels; the part file
/// keeps every byte that arrived.
#[derive(Default)]
pub struct ModelDownload(Mutex<Option<tokio::task::AbortHandle>>);

/// Clears [`ModelDownload`] when the download task ends, however it ends.
struct ClearRunning(AppHandle);

impl Drop for ClearRunning {
    fn drop(&mut self) {
        *self.0.state::<ModelDownload>().0.lock().unwrap() = None;
    }
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ModelStatus {
    /// Nothing on disk; `total` is the download size so the UI can show it.
    Missing { total: u64 },
    /// An interrupted download left a part file; `model_download` resumes it.
    Paused { done: u64, total: u64 },
    /// `model_download` is running.
    Downloading { done: u64, total: u64 },
    /// Verified file on disk, not in memory yet.
    Installed,
    /// In memory; `translate` works.
    Ready,
}

/// Payload of the `model://progress` event.
#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
}

#[tauri::command(async)]
pub fn model_status(
    app: AppHandle,
    download: State<'_, ModelDownload>,
    engine: State<'_, Engine>,
) -> ModelStatus {
    let part = std::fs::metadata(part_path(&model_path(&app)))
        .map(|meta| meta.len())
        .unwrap_or(0);
    if download.0.lock().unwrap().is_some() {
        return ModelStatus::Downloading {
            done: part,
            total: SIZE,
        };
    }
    if engine.0.lock().unwrap().is_some() {
        return ModelStatus::Ready;
    }
    if model_path(&app).exists() {
        return ModelStatus::Installed;
    }
    if part > 0 {
        ModelStatus::Paused {
            done: part,
            total: SIZE,
        }
    } else {
        ModelStatus::Missing { total: SIZE }
    }
}

/// Downloads (or resumes) the model, then loads it. Resolves once `translate`
/// works; rejects with `cancelled:` when `model_cancel` stopped it.
#[tauri::command]
pub async fn model_download(app: AppHandle) -> Result<(), String> {
    let task = {
        let download = app.state::<ModelDownload>();
        let mut running = download.0.lock().unwrap();
        if running.is_some() {
            return Err("already downloading".into());
        }
        // Built before spawning so an abort that lands before the task's first
        // poll still clears the slot.
        let task = tauri::async_runtime::spawn(fetch_model(app.clone(), ClearRunning(app.clone())));
        *running = Some(task.inner().abort_handle());
        task
    };

    task.await.map_err(|e| match e {
        tauri::Error::JoinError(e) if e.is_cancelled() => CANCELLED.to_owned(),
        e => e.to_string(),
    })?
}

async fn fetch_model(app: AppHandle, _clear: ClearRunning) -> Result<(), String> {
    let dest = model_path(&app);
    let url = url();
    let progress = |done| {
        let _ = app.emit("model://progress", Progress { done, total: SIZE });
    };
    download(client(), &url, &dest, &expected(), progress)
        .await
        .map_err(|e| e.to_string())?;
    load_into(&app).await
}

/// Stops the running download, keeping what arrived. Returns whether there
/// was one to stop.
#[tauri::command(async)]
pub fn model_cancel(download: State<'_, ModelDownload>) -> bool {
    match download.0.lock().unwrap().as_ref() {
        Some(handle) => {
            handle.abort();
            true
        }
        None => false,
    }
}

/// Deletes the downloaded model and any partial download, unloading it from
/// memory first. Succeeds when there was nothing to delete.
#[tauri::command(async)]
pub async fn model_remove(app: AppHandle) -> Result<(), String> {
    if app.state::<ModelDownload>().0.lock().unwrap().is_some() {
        return Err("download in progress; pause it first".into());
    }
    // Unload before unlinking: llama.cpp keeps the GGUF mapped, and Windows
    // refuses to delete a file that is still mapped.
    *app.state::<Engine>().0.lock().unwrap() = None;
    let dir = model_dir(&app);
    clear_models(&dir).map_err(|e| format!("{}: {e}", dir.display()))
}

/// Loads the downloaded model into memory. No-op when already loaded.
#[tauri::command]
pub async fn model_load(app: AppHandle) -> Result<(), String> {
    if app.state::<Engine>().0.lock().unwrap().is_some() {
        return Ok(());
    }
    if !model_path(&app).exists() {
        return Err("model not downloaded: call model_download first".into());
    }
    load_into(&app).await
}

async fn load_into(app: &AppHandle) -> Result<(), String> {
    let path = model_path(app);
    let translator = tauri::async_runtime::spawn_blocking(move || Translator::load(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    *app.state::<Engine>().0.lock().unwrap() = Some(translator);
    Ok(())
}

fn model_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("the app identifier resolves to a data directory")
        .join("models")
}

fn model_path(app: &AppHandle) -> PathBuf {
    model_dir(app).join(FILE)
}

/// Removes the GGUF and its `.part` twin from `dir`, sparing everything
/// else. Missing files are not errors, so clearing twice is harmless.
fn clear_models(dir: &Path) -> std::io::Result<()> {
    let gguf = dir.join(FILE);
    let part = part_path(&gguf);
    for path in [gguf, part] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn url() -> String {
    format!("https://modelscope.cn/api/v1/models/{REPO}/repo?Revision={REVISION}&FilePath={FILE}")
}

fn expected() -> Expected {
    Expected {
        size: SIZE,
        sha256: SHA256.to_owned(),
    }
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("t2w/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(60))
            .build()
            .expect("static client configuration is valid")
    })
}
#[cfg(test)]
mod tests {
    use super::*;

    /// Clearing removes the GGUF and its `.part` twin, spares everything
    /// else in the directory, and succeeds again when there is nothing left.
    #[test]
    fn clear_models_removes_gguf_and_part_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("t2w-clear-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let gguf = dir.join(FILE);
        std::fs::write(&gguf, b"model").unwrap();
        std::fs::write(part_path(&gguf), b"partial").unwrap();
        std::fs::write(dir.join("unrelated.txt"), b"keep").unwrap();

        clear_models(&dir).unwrap();

        assert!(!gguf.exists(), "the GGUF should be gone");
        assert!(!part_path(&gguf).exists(), "the part file should be gone");
        assert!(dir.join("unrelated.txt").exists(), "unrelated files stay");

        clear_models(&dir).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
