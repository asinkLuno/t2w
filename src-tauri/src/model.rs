//! Fetching Hy-MT2 GGUF variants from ModelScope and keeping them in memory.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

use resumable_download::{Expected, download, part_path};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{Engine, translator::Translator};

/// One downloadable GGUF variant of Hy-MT2-1.8B. The registry below is the
/// single source of truth: file names, sizes and checksums all derive from it.
pub struct Variant {
    /// Stable id; every command and UI row keys off it.
    pub key: &'static str,
    /// Human-readable name shown in settings.
    pub label: &'static str,
    repo: &'static str,
    revision: &'static str,
    file: &'static str,
    /// Size of `file` in bytes; the UI shows it and downloads verify it.
    pub size: u64,
    sha256: &'static str,
}

pub const VARIANTS: &[Variant] = &[
    Variant {
        key: "q4_k_m",
        label: "标准版 · Q4_K_M",
        repo: "Tencent-Hunyuan/Hy-MT2-1.8B-GGUF",
        revision: "ef1d40b8b315575d30d1eb6579996130b8fc0bb2",
        file: "Hy-MT2-1.8B-Q4_K_M.gguf",
        size: 1_133_080_448,
        sha256: "dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699",
    },
    Variant {
        key: "2bit",
        label: "轻量版 · 2Bit",
        repo: "Tencent-Hunyuan/Hy-MT2-1.8B-2Bit-GGUF",
        revision: "2de4479186408a3954fdd4fe30b34da99c5d56b9",
        file: "Hy-MT2-1.8B-2Bit.gguf",
        size: 600_534_880,
        sha256: "dcc33bbae9b28d923c8c76a64f6157840841d26f8774f3dfd770d5fabeeb1cd7",
    },
];

pub fn find_variant(key: &str) -> Option<&'static Variant> {
    VARIANTS.iter().find(|v| v.key == key)
}

/// Error text `model_download` rejects with when it was cancelled; the
/// frontend hides it.
const CANCELLED: &str = "cancelled: download cancelled";

/// The running download tasks, one per variant key. Aborting one cancels that
/// download; the part file keeps every byte that arrived.
#[derive(Default)]
pub struct ModelDownload(Mutex<HashMap<&'static str, tokio::task::AbortHandle>>);

/// Clears a [`ModelDownload`] entry when that variant's download task ends,
/// however it ends.
struct ClearRunning(AppHandle, &'static str);

impl Drop for ClearRunning {
    fn drop(&mut self) {
        self.0.state::<ModelDownload>().0.lock().unwrap().remove(self.1);
    }
}

/// The model loaded into memory: which variant it is, and its engine.
pub struct LoadedModel {
    pub key: &'static str,
    pub translator: Translator,
}

#[derive(Serialize)]
pub struct VariantStatus {
    key: &'static str,
    label: &'static str,
    /// Full file size, so the UI can show it in every state.
    size: u64,
    state: ModelState,
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ModelState {
    /// Nothing on disk.
    Missing,
    /// An interrupted download left a part file; `model_download` resumes it.
    Paused { done: u64 },
    /// `model_download` is running for this variant.
    Downloading { done: u64 },
    /// Verified file on disk, not in memory yet.
    Installed,
    /// In memory; `translate` works with this variant.
    Ready,
}

/// Payload of the `model://progress` event.
#[derive(Serialize, Clone)]
struct Progress {
    key: String,
    done: u64,
    total: u64,
}

/// Live facts win over disk facts: an in-flight download outranks a loaded or
/// installed model, and a loaded model outranks its own files on disk.
fn decide_state(downloading: bool, ready: bool, installed: bool, part: u64) -> ModelState {
    if downloading {
        ModelState::Downloading { done: part }
    } else if ready {
        ModelState::Ready
    } else if installed {
        ModelState::Installed
    } else if part > 0 {
        ModelState::Paused { done: part }
    } else {
        ModelState::Missing
    }
}

#[tauri::command(async)]
pub fn model_status(
    app: AppHandle,
    download: State<'_, ModelDownload>,
    engine: State<'_, Engine>,
) -> Vec<VariantStatus> {
    let running = download.0.lock().unwrap();
    let engine = engine.0.lock().unwrap();
    VARIANTS
        .iter()
        .map(|v| {
            let part = std::fs::metadata(part_path(&model_path(&app, v)))
                .map(|meta| meta.len())
                .unwrap_or(0);
            VariantStatus {
                key: v.key,
                label: v.label,
                size: v.size,
                state: decide_state(
                    running.contains_key(v.key),
                    engine.as_ref().is_some_and(|m| m.key == v.key),
                    model_path(&app, v).exists(),
                    part,
                ),
            }
        })
        .collect()
}

/// Downloads (or resumes) a variant, then loads it into memory. Resolves once
/// `translate` works with it; rejects with `cancelled:` when `model_cancel`
/// stopped it.
#[tauri::command]
pub async fn model_download(app: AppHandle, key: String) -> Result<(), String> {
    let variant = find_variant(&key).ok_or_else(|| format!("unknown model: {key}"))?;
    let task = {
        let download = app.state::<ModelDownload>();
        let mut running = download.0.lock().unwrap();
        if running.contains_key(variant.key) {
            return Err("already downloading".into());
        }
        // Built before spawning so an abort that lands before the task's first
        // poll still clears the slot.
        let task = tauri::async_runtime::spawn(fetch_model(
            app.clone(),
            variant,
            ClearRunning(app.clone(), variant.key),
        ));
        running.insert(variant.key, task.inner().abort_handle());
        task
    };

    task.await.map_err(|e| match e {
        tauri::Error::JoinError(e) if e.is_cancelled() => CANCELLED.to_owned(),
        e => e.to_string(),
    })?
}

async fn fetch_model(
    app: AppHandle,
    variant: &'static Variant,
    _clear: ClearRunning,
) -> Result<(), String> {
    let dest = model_path(&app, variant);
    let url = url(variant);
    let progress = |done| {
        let _ = app.emit(
            "model://progress",
            Progress {
                key: variant.key.to_owned(),
                done,
                total: variant.size,
            },
        );
    };
    download(client(), &url, &dest, &expected(variant), progress)
        .await
        .map_err(|e| e.to_string())?;
    load_into(&app, variant).await
}

/// Stops the running download of one variant, keeping what arrived. Returns
/// whether there was one to stop.
#[tauri::command(async)]
pub fn model_cancel(download: State<'_, ModelDownload>, key: String) -> bool {
    match download.0.lock().unwrap().get_mut(key.as_str()) {
        Some(handle) => {
            handle.abort();
            true
        }
        None => false,
    }
}

/// Deletes one variant's model and any partial download, unloading it from
/// memory first when it is the loaded one. Succeeds when there was nothing to
/// delete.
#[tauri::command(async)]
pub async fn model_remove(app: AppHandle, key: String) -> Result<(), String> {
    let variant = find_variant(&key).ok_or_else(|| format!("unknown model: {key}"))?;
    if app.state::<ModelDownload>().0.lock().unwrap().contains_key(variant.key) {
        return Err("download in progress; pause it first".into());
    }
    // Unload before unlinking: llama.cpp keeps the GGUF mapped, and Windows
    // refuses to delete a file that is still mapped.
    let engine_state = app.state::<Engine>();
    let mut engine = engine_state.0.lock().unwrap();
    if engine.as_ref().is_some_and(|m| m.key == variant.key) {
        *engine = None;
    }
    drop(engine);
    let dir = model_dir(&app);
    clear_models(&dir, variant.file).map_err(|e| format!("{}: {e}", dir.display()))
}

/// Loads a variant into memory, replacing whatever was loaded. No-op when
/// that variant is already the loaded one.
#[tauri::command]
pub async fn model_load(app: AppHandle, key: String) -> Result<(), String> {
    let variant = find_variant(&key).ok_or_else(|| format!("unknown model: {key}"))?;
    if app
        .state::<Engine>()
        .0
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|m| m.key == variant.key)
    {
        return Ok(());
    }
    if !model_path(&app, variant).exists() {
        return Err("model not downloaded: call model_download first".into());
    }
    load_into(&app, variant).await
}

async fn load_into(app: &AppHandle, variant: &'static Variant) -> Result<(), String> {
    let path = model_path(app, variant);
    let translator = tauri::async_runtime::spawn_blocking(move || Translator::load(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    *app.state::<Engine>().0.lock().unwrap() = Some(LoadedModel {
        key: variant.key,
        translator,
    });
    Ok(())
}

fn model_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("the app identifier resolves to a data directory")
        .join("models")
}

fn model_path(app: &AppHandle, variant: &Variant) -> PathBuf {
    model_dir(app).join(variant.file)
}

/// Removes one variant's GGUF and its `.part` twin from `dir`, sparing
/// everything else — including the other variants' files. Missing files are
/// not errors, so clearing twice is harmless.
fn clear_models(dir: &Path, file: &str) -> std::io::Result<()> {
    let gguf = dir.join(file);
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

fn url(variant: &Variant) -> String {
    format!(
        "https://modelscope.cn/api/v1/models/{}/repo?Revision={}&FilePath={}",
        variant.repo, variant.revision, variant.file
    )
}

fn expected(variant: &Variant) -> Expected {
    Expected {
        size: variant.size,
        sha256: variant.sha256.to_owned(),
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

    fn sample_variant() -> Variant {
        Variant {
            key: "sample",
            label: "Sample",
            repo: "ns/sample",
            revision: "0123456789abcdef0123456789abcdef01234567",
            file: "sample.gguf",
            size: 123,
            sha256: "abc123",
        }
    }

    /// The registry is the single source of truth for downloads; a typo'd
    /// entry only fails at download time, so check the shape of every entry.
    #[test]
    fn registry_entries_are_well_formed() {
        let mut keys = std::collections::HashSet::new();
        assert!(!VARIANTS.is_empty(), "at least one variant must ship");
        for v in VARIANTS {
            assert!(keys.insert(v.key), "duplicate variant key: {}", v.key);
            assert!(!v.label.is_empty(), "{} needs a label", v.key);
            assert!(v.repo.contains('/'), "{} repo needs a namespace", v.key);
            assert_eq!(v.revision.len(), 40, "{} revision must be a git sha", v.key);
            assert!(
                v.revision.chars().all(|c| c.is_ascii_hexdigit()),
                "{} revision must be hex",
                v.key
            );
            assert!(v.file.ends_with(".gguf"), "{} file must be a GGUF", v.key);
            assert!(v.size > 0, "{} size must be positive", v.key);
            assert_eq!(v.sha256.len(), 64, "{} sha256 must be a digest", v.key);
            assert!(
                v.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
                "{} sha256 must be lowercase hex",
                v.key
            );
        }
    }

    #[test]
    fn find_variant_resolves_registered_keys_only() {
        for v in VARIANTS {
            assert!(find_variant(v.key).is_some(), "{} must resolve", v.key);
        }
        assert!(find_variant("nope").is_none());
        assert!(find_variant("").is_none());
    }

    #[test]
    fn url_and_expected_follow_the_variant() {
        let v = sample_variant();
        assert_eq!(
            url(&v),
            "https://modelscope.cn/api/v1/models/ns/sample/repo\
             ?Revision=0123456789abcdef0123456789abcdef01234567&FilePath=sample.gguf"
        );
        let e = expected(&v);
        assert_eq!(e.size, 123);
        assert_eq!(e.sha256, "abc123");
    }

    /// Live facts win over disk facts: an in-flight download outranks a
    /// loaded or installed model, and a loaded model outranks its own files.
    #[test]
    fn decide_state_orders_live_facts_first() {
        assert!(matches!(
            decide_state(true, true, true, 5),
            ModelState::Downloading { done: 5 }
        ));
        assert!(matches!(decide_state(false, true, true, 9), ModelState::Ready));
        assert!(matches!(
            decide_state(false, false, true, 9),
            ModelState::Installed
        ));
        assert!(matches!(
            decide_state(false, false, false, 9),
            ModelState::Paused { done: 9 }
        ));
        assert!(matches!(decide_state(false, false, false, 0), ModelState::Missing));
    }

    /// Clearing one variant removes its GGUF and `.part` twin, spares the
    /// other variants sharing the directory, and succeeds again when there
    /// is nothing left.
    #[test]
    fn clear_models_removes_only_the_named_variant_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("t2w-clear-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.gguf");
        let b = dir.join("b.gguf");
        std::fs::write(&a, b"model").unwrap();
        std::fs::write(part_path(&a), b"partial").unwrap();
        std::fs::write(&b, b"other model").unwrap();
        std::fs::write(dir.join("unrelated.txt"), b"keep").unwrap();

        clear_models(&dir, "a.gguf").unwrap();

        assert!(!a.exists(), "the GGUF should be gone");
        assert!(!part_path(&a).exists(), "the part file should be gone");
        assert!(b.exists(), "the other variant stays");
        assert!(dir.join("unrelated.txt").exists(), "unrelated files stay");

        clear_models(&dir, "a.gguf").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}