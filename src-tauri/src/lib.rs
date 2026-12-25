mod model;
mod prompt;
mod translator;

use std::sync::Mutex;

use model::{ModelDownload, model_cancel, model_download, model_load, model_status};
use prompt::TargetLang;
use tauri::State;
use translator::Translator;

/// The loaded translation model, shared by every command.
#[derive(Default)]
struct Engine(Mutex<Option<Translator>>);

/// Translates `text` into `target_lang` (full English language name, e.g. "Japanese").
#[tauri::command(async)]
fn translate(
    engine: State<'_, Engine>,
    text: String,
    target_lang: String,
) -> Result<String, String> {
    let lang = TargetLang::new(&target_lang).map_err(|e| e.to_string())?;
    let mut slot = engine.0.lock().unwrap();
    slot.as_mut()
        .ok_or("model not loaded: call model_load first")?
        .translate(&lang, &text)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Engine::default())
        .manage(ModelDownload::default())
        .invoke_handler(tauri::generate_handler![
            translate,
            model_status,
            model_download,
            model_cancel,
            model_load
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
