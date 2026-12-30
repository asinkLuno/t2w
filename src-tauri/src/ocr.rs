//! Reading text out of photos with PaddleOCR models, then handing that text
//! to the Hy-MT translator. The pipeline is built lazily on first use from
//! the files the `ocr` package puts on disk.

use std::{io::Cursor, sync::Mutex};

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
fn ocr_text(pipeline: &mut RapidOcr, image: &RgbImage) -> Result<String, OcrError> {
    let output = pipeline.run_image(image)?;
    let text = output
        .lines
        .iter()
        .map(|line| line.text.trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if text.is_empty() {
        Err(OcrError::NoText)
    } else {
        Ok(text)
    }
}

/// Recognizes text in a base64-encoded image, then streams the Hy-MT
/// translation of that text. `image` is raw base64 of an image file;
/// `target_lang` is the same full language name `translate` takes.
#[tauri::command(async)]
pub fn ocr_translate(
    app: AppHandle,
    ocr: State<'_, Ocr>,
    engine: State<'_, Engine>,
    image: String,
    target_lang: String,
    on_token: Channel<String>,
) -> Result<(), String> {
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
    let text = ocr_text(guard.as_mut().unwrap(), &rgb).map_err(|e| e.to_string())?;
    drop(guard);

    engine
        .0
        .lock()
        .unwrap()
        .as_mut()
        .ok_or("model not loaded: call model_load first")?
        .translator
        .translate(&lang, &text, |piece| {
            let _ = on_token.send(piece.to_owned());
        })
        .map_err(|e| e.to_string())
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
        let text = ocr_text(&mut pipeline, &image).unwrap();
        assert!(text.contains("正品促销"), "got: {text}");
        assert!(
            text.lines().count() > 3,
            "got {} lines: {text}",
            text.lines().count()
        );
    }
}
