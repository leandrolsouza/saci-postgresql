use crate::{database::ConnectionTarget, i18n::tr};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

pub(crate) async fn choose(
    window: WebviewWindow,
    ext: &'static str,
    save: bool,
) -> Result<Option<PathBuf>, String> {
    let (send, receive) = oneshot::channel();
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter(ext, &[ext]);
    if save {
        dialog
            .set_file_name(if ext == "backup" {
                "database.backup".into()
            } else if ext == "sacischema" {
                "schema.sacischema".into()
            } else {
                format!("query.{ext}")
            })
            .save_file(move |choice| {
                let _ = send.send(choice);
            });
    } else {
        dialog.pick_file(move |choice| {
            let _ = send.send(choice);
        });
    }
    let Some(file) = receive.await.map_err(|_| {
        tr(
            "File dialog failed.",
            "Falha ao abrir o seletor de arquivos.",
        )
    })?
    else {
        return Ok(None);
    };
    let mut path = file.into_path().map_err(|e| e.to_string())?;
    if save && path.extension().is_none() {
        path.set_extension(ext);
        if path.exists() {
            return Err(tr(
                "Choose the existing file explicitly to replace it.",
                "Selecione o arquivo existente para confirmar a substituição.",
            )
            .into());
        }
    }
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    {
        return Err(format!(
            "{} .{ext}",
            tr(
                "Choose a file with extension",
                "Escolha um arquivo com extensão"
            )
        ));
    }
    Ok(Some(path))
}

fn name(path: &std::path::Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
pub async fn open_sql_file(window: WebviewWindow) -> Result<Option<(String, String)>, String> {
    let Some(path) = choose(window, "sql", false).await? else {
        return Ok(None);
    };
    let text = tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| e.to_string())?;
    Ok(Some((
        name(&path),
        text.trim_start_matches('\u{feff}').to_owned(),
    )))
}

#[tauri::command]
pub async fn save_sql_file(window: WebviewWindow, sql: String) -> Result<Option<String>, String> {
    let Some(path) = choose(window, "sql", true).await? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid path")?)
            .map_err(|e| e.to_string())?;
        temp.write_all(sql.as_bytes()).map_err(|e| e.to_string())?;
        temp.as_file().sync_all().map_err(|e| e.to_string())?;
        temp.persist(&path).map_err(|e| e.error.to_string())?;
        Ok(Some(name(&path)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize, Serialize)]
pub struct ImportProfile {
    name: String,
    target: ConnectionTarget,
}
#[derive(Deserialize)]
struct Import {
    profiles: Vec<ImportProfile>,
}
#[tauri::command]
pub async fn import_settings(window: WebviewWindow) -> Result<Vec<ImportProfile>, String> {
    let Some(path) = choose(window, "json", false).await? else {
        return Ok(vec![]);
    };
    let mut data =
        tauri::async_runtime::spawn_blocking(move || crate::storage::read_json::<Import>(&path))
            .await
            .map_err(|e| e.to_string())??
            .ok_or("JSON")?;
    if data.profiles.is_empty() {
        return Err(tr("No profiles found.", "Nenhum perfil encontrado.").into());
    }
    for profile in &mut data.profiles {
        profile.target.normalize()?;
    }
    Ok(data.profiles)
}

#[tauri::command]
pub fn validate_sql(sql: String) -> Result<usize, String> {
    sqlparser::parser::Parser::parse_sql(&sqlparser::dialect::PostgreSqlDialect {}, &sql)
        .map(|statements| statements.len())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_without_running() {
        assert_eq!(validate_sql("select 1; select 2;".to_string()), Ok(2));
        assert!(validate_sql("select (".to_string()).is_err());
    }
    #[test]
    fn import_passes_only_metadata_to_frontend() {
        let data:Import=serde_json::from_str(r#"{"profiles":[{"name":"example","credential_id":"ignore","target":{"host":"localhost","user":"dev","port":5432,"database":"db","tls":true,"password":"ignore"}}]}"#).unwrap();
        assert!(!serde_json::to_string(&data.profiles)
            .unwrap()
            .contains("ignore"));
    }
}
