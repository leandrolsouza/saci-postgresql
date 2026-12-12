use crate::i18n::tr;
use std::time::Duration;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

// Run before opening the workspace so Windows can exit safely for installation.
pub async fn check(app: tauri::AppHandle) {
    let Ok(updater) = app.updater() else {
        return;
    };
    let Ok(Ok(Some(mut update))) =
        tokio::time::timeout(Duration::from_secs(4), updater.check()).await
    else {
        return;
    };
    let install = app
        .dialog()
        .message(format!(
            "Saci PostgreSQL {}\n{}",
            update.version,
            tr(
                "Install this update now? Saci will close during installation.",
                "Instalar esta atualização agora? O Saci será fechado durante a instalação."
            )
        ))
        .buttons(MessageDialogButtons::OkCancelCustom(
            tr("Install", "Instalar").into(),
            tr("Later", "Mais tarde").into(),
        ))
        .blocking_show();
    if !install {
        return;
    }
    update.timeout = Some(Duration::from_secs(180));
    if update.download_and_install(|_, _| {}, || {}).await.is_err() {
        app.dialog()
            .message(tr(
                "Update failed. Saci will try again on the next launch.",
                "Falha na atualização. O Saci tentará novamente na próxima abertura.",
            ))
            .blocking_show();
    }
}
