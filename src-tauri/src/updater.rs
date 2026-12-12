use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, State};
#[cfg(windows)]
use {std::time::Duration, tauri::Manager, tauri_plugin_updater::UpdaterExt};

#[derive(Default)]
pub struct PendingUpdate {
    #[cfg(windows)]
    update: tokio::sync::Mutex<Option<tauri_plugin_updater::Update>>,
}

#[derive(Serialize)]
pub struct Versions {
    current: String,
    available: String,
}

#[derive(Serialize)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub enum Progress {
    Downloading { received: u64, total: Option<u64> },
    Verifying,
    Installing,
}

#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    manual: Option<bool>,
) -> Result<Option<Versions>, ()> {
    #[cfg(windows)]
    if manual == Some(true) || !cfg!(debug_assertions) {
        let pending = app.state::<PendingUpdate>();
        let mut slot = pending.update.lock().await;
        *slot = None;
        let updater = app.updater().map_err(|_| ())?;
        let Some(mut update) = tokio::time::timeout(Duration::from_secs(4), updater.check())
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?
        else {
            return Ok(None);
        };
        update.timeout = Some(Duration::from_secs(180));
        let versions = Versions {
            current: update.current_version.clone(),
            available: update.version.clone(),
        };
        // Manual checks must not start installation while sessions are open.
        if manual != Some(true) {
            *slot = Some(update);
        }
        return Ok(Some(versions));
    }
    #[cfg(not(windows))]
    let _ = (app, manual);
    Ok(None)
}

// Only install the exact release offered at startup. No URL or signature comes from the webview.
#[tauri::command]
pub async fn install_update(
    pending: State<'_, PendingUpdate>,
    version: String,
    progress: Channel<Progress>,
) -> Result<(), ()> {
    #[cfg(windows)]
    {
        let slot = pending.update.try_lock().map_err(|_| ())?;
        let update = slot.as_ref().filter(|u| u.version == version).ok_or(())?;
        let mut received = 0;
        let mut last = std::time::Instant::now();
        let bytes = update
            .download(
                |size, total| {
                    received += size as u64;
                    if last.elapsed() >= Duration::from_millis(80) || total == Some(received) {
                        let _ = progress.send(Progress::Downloading { received, total });
                        last = std::time::Instant::now();
                    }
                },
                || {
                    let _ = progress.send(Progress::Verifying);
                },
            )
            .await
            .map_err(|_| ())?;
        progress.send(Progress::Installing).map_err(|_| ())?;
        update.install(bytes).map_err(|_| ())
    }
    #[cfg(not(windows))]
    {
        let _ = (pending, version, progress);
        Err(())
    }
}
