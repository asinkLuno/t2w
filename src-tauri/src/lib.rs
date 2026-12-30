mod model;
mod prompt;
mod ocr;
mod translator;

use std::sync::Mutex;

use model::{LoadedModel, ModelDownload, model_cancel, model_download, model_load, model_remove, model_status};
use prompt::TargetLang;
use tauri::{State, ipc::Channel};

/// The loaded translation model, shared by every command.
#[derive(Default)]
struct Engine(Mutex<Option<LoadedModel>>);

/// Translates `text` into `target_lang` (full English language name, e.g. "Japanese").
///
/// Streams generated pieces to the frontend through `on_token` as they are produced.
#[tauri::command(async)]
fn translate(
    engine: State<'_, Engine>,
    text: String,
    target_lang: String,
    on_token: Channel<String>,
) -> Result<(), String> {
    let lang = TargetLang::new(&target_lang).map_err(|e| e.to_string())?;
    let mut slot = engine.0.lock().unwrap();
    slot.as_mut()
        .ok_or("model not loaded: call model_load first")?
        .translator.translate(&lang, &text, |piece| {
            let _ = on_token.send(piece.to_owned());
        })
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Engine::default())
        .manage(ModelDownload::default())
        .manage(ocr::TranslationPause::default())
        .manage(ocr::Ocr::default())
        .invoke_handler(tauri::generate_handler![
            translate,
            ocr::ocr_translate,
            ocr::set_translation_paused,
            model_status,
            model_download,
            model_cancel,
            model_remove,
            model_load
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
