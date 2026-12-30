//! Fetching model packages from ModelScope and keeping the translation model
//! in memory. A package is one or more files downloaded and verified with the
//! same machinery; the registry below is the single source of truth.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

use resumable_download::{Expected, download, part_path};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{Engine, ocr::Ocr, translator::Translator};

/// What a package is for. Translation packages load into the [`Engine`];
/// OCR packages are only files on disk, used in place.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Translation,
    Ocr,
}

impl Kind {
    /// The stable string the frontend keys sections off.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Translation => "translation",
            Kind::Ocr => "ocr",
        }
    }
}

/// One downloadable file of a package.
pub struct Asset {
    pub(crate) repo: &'static str,
    /// Pinned git sha on ModelScope, so a download can never drift.
    pub(crate) revision: &'static str,
    /// Where the file sits inside the repo; the `FilePath` of the URL. May
    /// name a subdirectory; the file always lands flat in the models dir.
    pub(crate) source: &'static str,
    /// Name the file lands under in the app's models directory.
    pub(crate) file: &'static str,
    /// Size of `file` in bytes; downloads verify it.
    pub(crate) size: u64,
    pub(crate) sha256: &'static str,
}

/// One downloadable model package. Every command and UI row keys off `key`.
pub struct Variant {
    /// Stable id; every command and UI row keys off it.
    pub key: &'static str,
    /// Human-readable name shown in settings.
    pub label: &'static str,
    pub kind: Kind,
    pub(crate) assets: &'static [Asset],
}

impl Variant {
    /// Full download size, shown in the UI and used as the progress total.
    pub fn size(&self) -> u64 {
        self.assets.iter().map(|a| a.size).sum()
    }
}

/// Hy-MT2 GGUF variants, one file each. The two repos have separate git
/// histories, so each pins its own commit.
const TENCENT_Q4_REV: &str = "ef1d40b8b315575d30d1eb6579996130b8fc0bb2";
const TENCENT_2BIT_REV: &str = "847e42300577c8c827e18765da3ac347640d4551";

/// PaddleOCR ONNX assets from RapidOCR, pinned to the master commit the
/// upstream v3.9.0 tag shipped with — the revision that holds PP-OCRv6.
const RAPID_REPO: &str = "RapidAI/RapidOCR";
const RAPID_MASTER_REV: &str = "64de4be82d6cf31eb19986353f09e977c361d8bd";

pub const VARIANTS: &[Variant] = &[
    Variant {
        key: "q4_k_m",
        label: "标准版 · Q4_K_M",
        kind: Kind::Translation,
        assets: &[Asset {
            repo: "Tencent-Hunyuan/Hy-MT2-1.8B-GGUF",
            revision: TENCENT_Q4_REV,
            source: "Hy-MT2-1.8B-Q4_K_M.gguf",
            file: "Hy-MT2-1.8B-Q4_K_M.gguf",
            size: 1_133_080_448,
            sha256: "dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699",
        }],
    },
    Variant {
        key: "2bit",
        label: "轻量版 · 2Bit",
        kind: Kind::Translation,
        assets: &[Asset {
            repo: "Tencent-Hunyuan/Hy-MT2-1.8B-2Bit-GGUF",
            revision: TENCENT_2BIT_REV,
            source: "Hy-MT2-1.8B-2Bit.gguf",
            file: "Hy-MT2-1.8B-2Bit.gguf",
            size: 600_534_880,
            sha256: "dcc33bbae9b28d923c8c76a64f6157840841d26f8774f3dfd770d5fabeeb1cd7",
        }],
    },
    Variant {
        key: "ocr",
        label: "识图模型 · PaddleOCR",
        kind: Kind::Ocr,
        assets: &[
            Asset {
                repo: RAPID_REPO,
                revision: RAPID_MASTER_REV,
                source: "onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx",
                file: "PP-OCRv6_det_small.onnx",
                size: 9_929_594,
                sha256: "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f",
            },
            Asset {
                repo: RAPID_REPO,
                revision: RAPID_MASTER_REV,
                source: "onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
                file: "PP-OCRv6_rec_small.onnx",
                size: 21_234_383,
                sha256: "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
            },
            Asset {
                repo: RAPID_REPO,
                revision: RAPID_MASTER_REV,
                source: "onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx",
                file: "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
                size: 585_532,
                sha256: "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c",
            },
            Asset {
                repo: RAPID_REPO,
                revision: RAPID_MASTER_REV,
                source: "paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
                file: "ppocrv6_dict.txt",
                size: 74_947,
                sha256: "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
            },
        ],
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

/// The translation model loaded into memory: which variant it is, and its engine.
pub struct LoadedModel {
    pub key: &'static str,
    pub translator: Translator,
}

#[derive(Serialize)]
pub struct VariantStatus {
    key: &'static str,
    label: &'static str,
    kind: &'static str,
    /// Full package size, so the UI can show it in every state.
    size: u64,
    /// Flattened, so the tagged enum's `state` lands on the status object
    /// itself — the frontend switches on a string, not a nested object.
    #[serde(flatten)]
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
    /// Verified files on disk, not in memory yet (never reported for OCR).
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
            // The largest part file is the resume point of the asset currently
            // being fetched; progress events carry the cumulative count.
            let part = v
                .assets
                .iter()
                .map(|a| {
                    std::fs::metadata(part_path(&asset_path(&app, a)))
                        .map(|meta| meta.len())
                        .unwrap_or(0)
                })
                .max()
                .unwrap_or(0);
            VariantStatus {
                key: v.key,
                label: v.label,
                kind: v.kind.as_str(),
                size: v.size(),
                state: decide_state(
                    running.contains_key(v.key),
                    engine.as_ref().is_some_and(|m| m.key == v.key),
                    v.assets.iter().all(|a| asset_path(&app, a).exists()),
                    part,
                ),
            }
        })
        .collect()
}

/// Downloads (or resumes) a package, then loads it into memory when it is a
/// translation model. Resolves once the package is usable; rejects with
/// `cancelled:` when `model_cancel` stopped it.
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
    let total = variant.size();
    // Each asset resumes from its own part file; progress is cumulative.
    let mut done_before = 0u64;
    for asset in variant.assets {
        let dest = asset_path(&app, asset);
        let url = url(asset);
        let progress = |done| {
            let _ = app.emit(
                "model://progress",
                Progress {
                    key: variant.key.to_owned(),
                    done: done_before + done,
                    total,
                },
            );
        };
        download(client(), &url, &dest, &expected(asset), progress)
            .await
            .map_err(|e| e.to_string())?;
        done_before += asset.size;
    }
    if variant.kind == Kind::Translation {
        load_into(&app, variant).await?;
    }
    Ok(())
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

/// Deletes one package's files and any partial downloads, unloading whatever
/// holds them open first. Succeeds when there was nothing to delete.
#[tauri::command(async)]
pub async fn model_remove(app: AppHandle, ocr: State<'_, Ocr>, key: String) -> Result<(), String> {
    let variant = find_variant(&key).ok_or_else(|| format!("unknown model: {key}"))?;
    if app.state::<ModelDownload>().0.lock().unwrap().contains_key(variant.key) {
        return Err("download in progress; pause it first".into());
    }
    // Unload before unlinking: llama.cpp keeps the GGUF mapped and ONNX
    // Runtime keeps the session data, and Windows refuses to delete a file
    // that is still mapped.
    if variant.kind == Kind::Translation {
        let engine_state = app.state::<Engine>();
        let mut engine = engine_state.0.lock().unwrap();
        if engine.as_ref().is_some_and(|m| m.key == variant.key) {
            *engine = None;
        }
    } else {
        ocr.clear();
    }
    let dir = model_dir(&app);
    for asset in variant.assets {
        clear_models(&dir, asset.file).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    Ok(())
}

/// Loads a translation variant into memory, replacing whatever was loaded.
/// No-op when that variant is already the loaded one, or for OCR packages,
/// which have nothing to preload.
#[tauri::command]
pub async fn model_load(app: AppHandle, key: String) -> Result<(), String> {
    let variant = find_variant(&key).ok_or_else(|| format!("unknown model: {key}"))?;
    if variant.kind == Kind::Ocr {
        return Ok(());
    }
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
    if variant
        .assets
        .iter()
        .any(|a| !asset_path(&app, a).exists())
    {
        return Err("model not downloaded: call model_download first".into());
    }
    load_into(&app, variant).await
}

async fn load_into(app: &AppHandle, variant: &'static Variant) -> Result<(), String> {
    let path = asset_path(app, &variant.assets[0]);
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

pub(crate) fn model_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("the app identifier resolves to a data directory")
        .join("models")
}

fn asset_path(app: &AppHandle, asset: &Asset) -> PathBuf {
    model_dir(app).join(asset.file)
}

/// Removes one package's files and their `.part` twins from `dir`, sparing
/// everything else — including the other packages' files. Missing files are
/// not errors, so clearing twice is harmless.
fn clear_models(dir: &Path, file: &str) -> std::io::Result<()> {
    let file_path = dir.join(file);
    let part = part_path(&file_path);
    for path in [file_path, part] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn url(asset: &Asset) -> String {
    format!(
        "https://modelscope.cn/api/v1/models/{}/repo?Revision={}&FilePath={}",
        asset.repo, asset.revision, asset.source
    )
}

fn expected(asset: &Asset) -> Expected {
    Expected {
        size: asset.size,
        sha256: asset.sha256.to_owned(),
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

    fn sample_asset() -> Asset {
        Asset {
            repo: "ns/sample",
            revision: "0123456789abcdef0123456789abcdef01234567",
            source: "sample.gguf",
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
            assert!(!v.assets.is_empty(), "{} needs assets", v.key);
            assert_eq!(v.size(), v.assets.iter().map(|a| a.size).sum::<u64>());
            for a in v.assets {
                assert!(a.repo.contains('/'), "{} repo needs a namespace", v.key);
                assert_eq!(a.revision.len(), 40, "{} revision must be a git sha", v.key);
                assert!(!a.source.is_empty(), "{} source must be set", v.key);
                assert!(
                    a.revision.chars().all(|c| c.is_ascii_hexdigit()),
                    "{} revision must be hex",
                    v.key
                );
                match v.kind {
                    Kind::Translation => assert!(
                        a.file.ends_with(".gguf"),
                        "{} translation asset must be a GGUF",
                        v.key
                    ),
                    Kind::Ocr => assert!(
                        a.file.ends_with(".onnx") || a.file.ends_with(".txt"),
                        "{} OCR asset must be a model or dictionary",
                        v.key
                    ),
                }
                assert!(a.size > 0, "{} size must be positive", v.key);
                assert_eq!(a.sha256.len(), 64, "{} sha256 must be a digest", v.key);
                assert!(
                    a.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
                    "{} sha256 must be lowercase hex",
                    v.key
                );
            }
        }
    }

    /// The OCR package carries exactly the filenames `ppocr_v6_small` resolves.
    #[test]
    fn ocr_package_names_match_rapidocr() {
        let ocr = find_variant("ocr").unwrap();
        let files: Vec<_> = ocr.assets.iter().map(|a| a.file).collect();
        for name in [
            "PP-OCRv6_det_small.onnx",
            "PP-OCRv6_rec_small.onnx",
            "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
            "ppocrv6_dict.txt",
        ] {
            assert!(files.contains(&name), "missing {name}");
        }
        assert_eq!(files.len(), 4, "unexpected extra OCR assets");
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
    fn url_and_expected_follow_the_asset() {
        let a = sample_asset();
        assert_eq!(
            url(&a),
            "https://modelscope.cn/api/v1/models/ns/sample/repo\
             ?Revision=0123456789abcdef0123456789abcdef01234567&FilePath=sample.gguf"
        );
        let e = expected(&a);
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

    /// Clearing one asset removes it and its `.part` twin, spares the other
    /// packages' files sharing the directory, and succeeds again when there
    /// is nothing left.
    #[test]
    fn clear_models_removes_only_the_named_file_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("t2w-clear-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.gguf");
        let b = dir.join("b.gguf");
        std::fs::write(&a, b"model").unwrap();
        std::fs::write(part_path(&a), b"partial").unwrap();
        std::fs::write(&b, b"other model").unwrap();
        std::fs::write(dir.join("unrelated.txt"), b"keep").unwrap();

        clear_models(&dir, "a.gguf").unwrap();

        assert!(!a.exists(), "the file should be gone");
        assert!(!part_path(&a).exists(), "the part file should be gone");
        assert!(b.exists(), "the other package's file stays");
        assert!(dir.join("unrelated.txt").exists(), "unrelated files stay");

        clear_models(&dir, "a.gguf").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
    /// The serialized `VariantStatus` is the IPC contract the settings UI is
    /// built on: the frontend switches on a string `state`, so the tag must
    /// sit flat on the status object, not nested under it.
    #[test]
    fn variant_status_serializes_with_a_flat_state_tag() {
        let status = VariantStatus {
            key: "q4_k_m",
            label: "标准版 · Q4_K_M",
            kind: Kind::Translation.as_str(),
            size: 1_133_080_448,
            state: ModelState::Paused { done: 5 },
        };
        assert_eq!(
            serde_json::to_string(&status).unwrap(),
            r#"{"key":"q4_k_m","label":"标准版 · Q4_K_M","kind":"translation","size":1133080448,"state":"paused","done":5}"#
        );
    }

    /// Live proof that the registry URLs resolve and byte-verify through the
    /// same `download` call the app uses. Heavy network traffic, so ignored
    /// by default; run with `cargo test -- --ignored`.
    #[test]
    #[ignore = "downloads the real OCR package from ModelScope"]
    fn live_ocr_assets_download_from_modelscope() {
        let dir = std::env::temp_dir().join("t2w-live-ocr-check");
        std::fs::create_dir_all(&dir).unwrap();
        let ocr = find_variant("ocr").unwrap();
        for a in ocr.assets {
            let dest = dir.join(a.file);
            tauri::async_runtime::block_on(download(
                client(),
                &url(a),
                &dest,
                &expected(a),
                |_| {},
            ))
            .unwrap();
            assert_eq!(
                std::fs::metadata(&dest).unwrap().len(),
                a.size,
                "{} landed with the wrong size",
                a.file
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
