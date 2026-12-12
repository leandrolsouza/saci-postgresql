use std::sync::atomic::{AtomicBool, Ordering};

// Saci has one main window. Background tasks use its current language too.
static PORTUGUESE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn set_language(language: String) {
    PORTUGUESE.store(language == "pt-BR", Ordering::Relaxed);
}

pub(crate) fn tr(english: &'static str, portuguese: &'static str) -> &'static str {
    if PORTUGUESE.load(Ordering::Relaxed) {
        portuguese
    } else {
        english
    }
}
