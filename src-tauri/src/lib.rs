/// Quits the app: the sidebar's quit button. Keys live only in memory, so
/// they go with the process.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// The clipboard's text, read natively: the web view's `navigator.clipboard`
/// makes macOS ask with a "Paste" button every time.
#[tauri::command]
fn read_clipboard_text(app: tauri::AppHandle) -> Option<String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().read_text().ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![quit_app, read_clipboard_text])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
