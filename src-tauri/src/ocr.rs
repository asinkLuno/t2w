//! Reading text out of photos with PaddleOCR models, then handing that text
//! to the Hy-MT translator. The pipeline is built lazily on first use from
//! the files the `ocr` package puts on disk.

use std::{io::Cursor, sync::{Condvar, Mutex}};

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

/// Gate that pauses the photo translation loop between lines: the flag is
/// set while paused, and the condvar wakes the worker on resume.
#[derive(Default)]
pub struct TranslationPause(Mutex<bool>, Condvar);

impl TranslationPause {
    /// Blocks while the gate is paused; returns at once otherwise.
    fn wait_if_paused(&self) {
        let mut paused = self.0.lock().unwrap();
        while *paused {
            paused = self.1.wait(paused).unwrap();
        }
    }

    /// Flips the gate and wakes every paused worker.
    fn set(&self, paused: bool) {
        *self.0.lock().unwrap() = paused;
        self.1.notify_all();
    }
}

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
    gate: State<'_, TranslationPause>,
    image: String,
    target_lang: String,
    on_token: Channel<String>,
) -> Result<(), String> {
    // A fresh run always starts running, even if the previous one was
    // left paused and is still waiting between lines.
    gate.set(false);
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

    for line in lines {
        // Lock per line, not per run: a paused run must not hold the
        // translator hostage against text translations.
        gate.wait_if_paused();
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

/// Pauses or resumes the running photo translation: while paused, the
/// worker waits between lines and the translator sits idle.
#[tauri::command]
pub fn set_translation_paused(gate: State<'_, TranslationPause>, paused: bool) {
    gate.set(paused);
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

    /// The pause gate must hold the worker between lines and release it
    /// the moment the gate is opened.
    #[test]
    fn pause_gate_blocks_until_resumed() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::time::Duration;

        let gate = Arc::new(TranslationPause::default());
        gate.set(true);
        let done = Arc::new(AtomicBool::new(false));
        let worker = {
            let gate = gate.clone();
            let done = done.clone();
            std::thread::spawn(move || {
                gate.wait_if_paused();
                done.store(true, Ordering::SeqCst);
            })
        };
        std::thread::sleep(Duration::from_millis(150));
        assert!(!done.load(Ordering::SeqCst), "worker ran while paused");
        gate.set(false);
        worker.join().unwrap();
        assert!(done.load(Ordering::SeqCst));
    }
}
