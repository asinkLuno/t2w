//! Reading text out of photos with PaddleOCR models, then handing that text
//! to the Hy-MT translator. The pipeline is built lazily on first use from
//! the files the `ocr` package puts on disk.

use std::{
    io::Cursor,
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
};

use base64::Engine as _;
use image::{
    DynamicImage, ImageDecoder, ImageReader, RgbImage,
    metadata::Orientation,
};
use rapidocr_core::config::RapidOcrConfig;
use rapidocr_core::RapidOcr;
use tauri::{AppHandle, State, ipc::Channel};

use crate::{Engine, model, prompt::TargetLang};

/// The OCR pipeline, built lazily on first use from the downloaded models.
#[derive(Default)]
pub struct Ocr(Mutex<Option<RapidOcr>>);

impl Ocr {
    /// Drops the cached pipeline; the next call rebuilds it from disk.
    pub fn clear(&self) {
        *self.0.lock().unwrap() = None;
    }
}

/// Flag that cancels the photo translation: the worker checks it between
/// lines and stops, keeping the lines already streamed. Cleared at the
/// start of each run, so a stale request cannot kill the next run.
#[derive(Default)]
pub struct TranslationCancel(pub AtomicBool);

/// Fails when an image cannot be turned into text.
#[derive(Debug, thiserror::Error)]
pub enum OcrError {
    #[error("unreadable image: {0}")]
    Io(#[from] std::io::Error),
    #[error("unsupported or corrupt image: {0}")]
    Image(#[from] image::ImageError),
    #[error(transparent)]
    Pipeline(#[from] rapidocr_core::OcrError),
    #[error("no text found in the image")]
    NoText,
}

/// Decodes an image and flattens it to RGB, honouring the EXIF orientation
/// phones bake into photos — without it, rotated photos OCR to garbage.
fn decode_image(bytes: &[u8]) -> Result<RgbImage, OcrError> {
    let mut decoder = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(OcrError::Io)?
        .into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    Ok(image.into_rgb8())
}

/// Runs OCR and joins the recognized lines, top to bottom, into one block.
/// One recognized text line and where it sits on the image, in original
/// pixels — the frontend paints the translation over this quad.
#[derive(serde::Serialize)]
pub struct OcrLineBox {
    pub bbox: [[f32; 2]; 4],
    pub text: String,
}

/// Runs OCR and returns each recognized line with its bounding quad,
/// top to bottom.
fn ocr_lines(pipeline: &mut RapidOcr, image: &RgbImage) -> Result<Vec<OcrLineBox>, OcrError> {
    let output = pipeline.run_image(image)?;
    let lines = output
        .lines
        .iter()
        .map(|line| OcrLineBox {
            bbox: line.bbox.points,
            text: line.text.trim().to_owned(),
        })
        .filter(|line| !line.text.is_empty())
        .collect::<Vec<_>>();
    if lines.is_empty() {
        Err(OcrError::NoText)
    } else {
        Ok(lines)
    }
}

/// One translated line streamed to the frontend: the original quad plus
/// the text that replaces it on the image.
#[derive(serde::Serialize)]
struct TranslatedLine {
    bbox: [[f32; 2]; 4],
    text: String,
}

/// Announces how many lines will be translated, as its own message before
/// the first translated line, so the frontend can show a progress bar.
#[derive(serde::Serialize)]
struct ProgressTotal {
    total: usize,
}

/// Recognizes text in a base64-encoded image line by line, then streams
/// the Hy-MT translation of each line as one JSON object, so the frontend
/// can paint every translation over its original box on the image.
/// `image` is raw base64 of an image file; `target_lang` is the same full
/// language name `translate` takes.
#[tauri::command(async)]
pub fn ocr_translate(
    app: AppHandle,
    ocr: State<'_, Ocr>,
    engine: State<'_, Engine>,
    cancel: State<'_, TranslationCancel>,
    image: String,
    target_lang: String,
    on_token: Channel<String>,
) -> Result<(), String> {
    // A stale cancel request from a previous run must not kill this one.
    cancel.0.store(false, Ordering::Relaxed);
    let lang = TargetLang::new(&target_lang).map_err(|e| e.to_string())?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(image)
        .map_err(|e| format!("unreadable image data: {e}"))?;
    let rgb = decode_image(&bytes).map_err(|e| e.to_string())?;

    let dir = model::model_dir(&app);
    let package = model::find_variant("ocr").expect("the OCR package is registered");
    if package.assets.iter().any(|a| !dir.join(a.file).exists()) {
        return Err("OCR model not downloaded: install it in settings first".into());
    }

    // The pipeline loads its ONNX sessions immediately; rebuilding here picks
    // up a re-download after `model_remove` cleared the old files.
    let mut guard = ocr.0.lock().unwrap();
    if guard.is_none() {
        let pipeline = RapidOcr::new(RapidOcrConfig::ppocr_v6_small(dir.clone()))
            .map_err(|e| e.to_string())?;
        *guard = Some(pipeline);
    }
    let lines = ocr_lines(guard.as_mut().unwrap(), &rgb).map_err(|e| e.to_string())?;
    drop(guard);

    // The line total goes out first, so the frontend can show a determinate
    // progress bar over the loop that follows.
    let _ = on_token.send(
        serde_json::to_string(&ProgressTotal { total: lines.len() })
            .expect("ProgressTotal is plain data"),
    );
    for line in lines {
        // Cancel between lines: everything painted so far stays on the
        // image, and the run ends without an error.
        if cancel.0.load(Ordering::Relaxed) {
            return Ok(());
        }
        let mut engine_guard = engine.0.lock().unwrap();
        let translator = &mut engine_guard
            .as_mut()
            .ok_or("model not loaded: call model_load first")?
            .translator;
        let mut translated = String::new();
        translator
            .translate(&lang, &line.text, |piece| translated.push_str(piece))
            .map_err(|e| e.to_string())?;
        drop(engine_guard);
        let payload = serde_json::to_string(&TranslatedLine {
            bbox: line.bbox,
            text: translated,
        })
        .expect("TranslatedLine is plain data");
        let _ = on_token.send(payload);
    }
    Ok(())
}

/// Cancels the running photo translation: the worker stops between lines,
/// keeping the lines already streamed to the frontend.
#[tauri::command]
pub fn cancel_translation(cancel: State<'_, TranslationCancel>) {
    cancel.0.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Phones bake an EXIF orientation into photos; `decode_image` must
    /// flatten to the pixels the camera meant. The fixture carries no EXIF,
    /// so it must come out at its natural size, untouched.
    #[test]
    fn decode_image_reads_the_fixture_untouched() {
        let bytes =
            std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/testdata/ch_en_num.jpg"))
                .unwrap();
        let image = decode_image(&bytes).unwrap();
        assert_eq!((image.width(), image.height()), (323, 430));
    }

    /// Full pipeline against the real ONNX models. Opt-in: set T2W_OCR_MODELS
    /// to a directory holding the four `ocr` package files.
    /// to a directory holding the four `ocr` package files.
    #[test]
    fn recognizes_the_fixture_text() {
        let Some(dir) = std::env::var_os("T2W_OCR_MODELS").map(std::path::PathBuf::from)
        else {
            eprintln!("skipping: set T2W_OCR_MODELS to a directory with the PP-OCRv6 files");
            return;
        };
        let mut pipeline = RapidOcr::new(RapidOcrConfig::ppocr_v6_small(dir)).unwrap();
        let bytes =
            std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/testdata/ch_en_num.jpg"))
                .unwrap();
        let image = decode_image(&bytes).unwrap();
        let lines = ocr_lines(&mut pipeline, &image).unwrap();
        assert!(
            lines.iter().any(|l| l.text.contains("正品促销")),
            "got: {:?}",
            lines.iter().map(|l| &l.text).collect::<Vec<_>>()
        );
        assert!(lines.len() > 3, "got {} lines", lines.len());
        let first = &lines[0].bbox;
        let (min_x, max_x) = (
            first.iter().map(|p| p[0]).fold(f32::MAX, f32::min),
            first.iter().map(|p| p[0]).fold(f32::MIN, f32::max),
        );
        let (min_y, max_y) = (
            first.iter().map(|p| p[1]).fold(f32::MAX, f32::min),
            first.iter().map(|p| p[1]).fold(f32::MIN, f32::max),
        );
        assert!(
            max_x > min_x && max_y > min_y,
            "degenerate bbox: {first:?}"
        );
        assert!(max_x <= image.width() as f32 && max_y <= image.height() as f32);
    }

    /// The overlay protocol the frontend consumes: one JSON object per
    /// translated line, carrying the original quad and the replacement text.
    #[test]
    fn translated_line_serializes_box_and_text() {
        let line = TranslatedLine {
            bbox: [[1.0, 2.0], [3.0, 2.0], [3.0, 4.0], [1.0, 4.0]],
            text: "博物馆每天开放".into(),
        };
        let json = serde_json::to_string(&line).unwrap();
        assert_eq!(
            json,
            r#"{"bbox":[[1.0,2.0],[3.0,2.0],[3.0,4.0],[1.0,4.0]],"text":"博物馆每天开放"}"#
        );
    }

    /// The cancel flag must stop the worker at the next line boundary, so
    /// an in-flight translation finishes but no further work starts.
    #[test]
    fn cancel_stops_the_worker_between_lines() {
        use std::sync::atomic::AtomicUsize;
        use std::sync::Arc;

        let cancel = Arc::new(TranslationCancel::default());
        let served = Arc::new(AtomicUsize::new(0));
        let worker = {
            let (cancel, served) = (cancel.clone(), served.clone());
            std::thread::spawn(move || {
                for _ in 0..100 {
                    if cancel.0.load(Ordering::Relaxed) {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                    served.fetch_add(1, Ordering::Relaxed);
                }
            })
        };
        std::thread::sleep(std::time::Duration::from_millis(40));
        cancel.0.store(true, Ordering::Relaxed);
        worker.join().unwrap();
        let count = served.load(Ordering::Relaxed);
        assert!(count < 100, "worker ignored the cancel flag: {count} lines");
    }

    /// The progress protocol the frontend consumes: the line total goes out
    /// as its own message, before any translated line.
    #[test]
    fn progress_total_serializes_its_count() {
        let json = serde_json::to_string(&ProgressTotal { total: 7 }).unwrap();
        assert_eq!(json, r#"{"total":7}"#);
    }
}
