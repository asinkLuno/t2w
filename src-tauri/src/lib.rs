// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

mod prompt;
mod translator;

use std::sync::Mutex;

use prompt::TargetLang;
use tauri::State;
use translator::Translator;

/// The loaded translation model, shared by every command.
#[derive(Default)]
struct Engine(Mutex<Option<Translator>>);

/// Loads a Hy-MT2 GGUF model from `path`, replacing any model loaded before.
#[tauri::command(async)]
fn load_model(engine: State<'_, Engine>, path: String) -> Result<(), String> {
    let translator = Translator::load(std::path::Path::new(&path)).map_err(|e| e.to_string())?;
    *engine.0.lock().unwrap() = Some(translator);
    Ok(())
}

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
        .ok_or("model not loaded: call load_model first")?
        .translate(&lang, &text)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Engine::default())
        .invoke_handler(tauri::generate_handler![greet, load_model, translate])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
