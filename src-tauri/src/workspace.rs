use crate::i18n::tr;
use aes_gcm::{
    aead::{Aead, AeadCore, OsRng},
    Aes256Gcm, KeyInit, Nonce,
};
use std::{collections::HashSet, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::{
    database::ConnectionTarget,
    relation_data::RelationTarget,
    storage::{read_json, write_json},
};

const FILE_NAME: &str = "sql-workspace.json";
const VERSION: u32 = 1;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    version: u32,
    #[serde(default)]
    encrypted: bool,
    active_id: u32,
    next_id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sidebar_open: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sidebar_width: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    connection_profiles: Option<Vec<Uuid>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    selected_profile_id: Option<Uuid>,
    #[serde(default)]
    library: Vec<LibraryEntry>,
    #[serde(default)]
    favorite_profiles: Vec<Uuid>,
    #[serde(default)]
    favorite_objects: Vec<(Uuid, String, String)>,
    #[serde(default)]
    recent_profiles: Vec<Uuid>,
    tabs: Vec<SavedTab>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryEntry {
    id: String,
    name: String,
    sql: String,
    folder: String,
    tags: String,
    description: String,
    favorite: bool,
    snippet: bool,
    profile_id: Option<Uuid>,
    connection_target: Option<ConnectionTarget>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedTab {
    id: u32,
    title: Option<String>,
    #[serde(default)]
    pinned: bool,
    sql: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    data_view: Option<RelationTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    connection_target: Option<ConnectionTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    editor_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expanded_pane: Option<ExpandedPane>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    column_widths: Vec<(u32, Vec<(String, u32)>)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    column_orders: Vec<(u32, Vec<String>)>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum ExpandedPane {
    Editor,
    Output,
}

impl Workspace {
    fn validate(&self) -> Result<(), String> {
        if self.version != VERSION {
            return Err(tr(
                "Unsupported workspace file version.",
                "A versão do arquivo de abas não é compatível.",
            )
            .into());
        }
        let mut ids = HashSet::new();
        if self
            .tabs
            .iter()
            .any(|tab| tab.id == 0 || tab.id >= self.next_id || !ids.insert(tab.id))
            || !ids.contains(&self.active_id)
        {
            return Err(tr(
                "The workspace file contains an invalid list of tabs.",
                "O arquivo contém uma lista de abas inválida.",
            )
            .into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Sealed {
    nonce: [u8; 12],
    ciphertext: Vec<u8>,
}

fn crypto_error() -> String {
    tr(
        "Could not access the encrypted workspace. Check the system keychain.",
        "Não foi possível acessar as abas criptografadas. Verifique o cofre do sistema.",
    )
    .into()
}

pub(crate) fn workspace_key(service: &str, create: bool) -> Result<Aes256Gcm, String> {
    let entry = keyring::Entry::new(service, "workspace-aes256-v1").map_err(|_| crypto_error())?;
    let bytes = match entry.get_secret() {
        Ok(key) => key,
        Err(keyring::Error::NoEntry) if create => {
            let key = Aes256Gcm::generate_key(OsRng);
            entry.set_secret(&key).map_err(|_| crypto_error())?;
            key.to_vec()
        }
        _ => return Err(crypto_error()),
    };
    Aes256Gcm::new_from_slice(&bytes).map_err(|_| crypto_error())
}
pub(crate) fn seal(workspace: &impl Serialize, key: &Aes256Gcm) -> Result<Sealed, String> {
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let bytes = serde_json::to_vec(workspace).map_err(|_| crypto_error())?;
    let ciphertext = key
        .encrypt(&nonce, bytes.as_slice())
        .map_err(|_| crypto_error())?;
    Ok(Sealed {
        nonce: nonce.into(),
        ciphertext,
    })
}
pub(crate) fn unseal<T: serde::de::DeserializeOwned>(
    data: Sealed,
    key: &Aes256Gcm,
) -> Result<T, String> {
    let bytes = key
        .decrypt(Nonce::from_slice(&data.nonce), data.ciphertext.as_slice())
        .map_err(|_| crypto_error())?;
    serde_json::from_slice(&bytes).map_err(|_| crypto_error())
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn load_workspace(app: AppHandle) -> Result<Option<Workspace>, String> {
    let path = data_dir(&app)?.join(FILE_NAME);
    tauri::async_runtime::spawn_blocking(move || {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Stored {
            Plain(Workspace),
            Encrypted(Sealed),
        }
        let workspace = match read_json::<Stored>(&path)? {
            None => None,
            Some(Stored::Plain(value)) => Some(value),
            Some(Stored::Encrypted(data)) => Some(unseal(
                data,
                &workspace_key(app.config().identifier.as_str(), false)?,
            )?),
        };
        if let Some(workspace) = &workspace {
            workspace.validate()?;
        }
        Ok(workspace)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_and_authenticated_roundtrip() {
        let mut w: Workspace = serde_json::from_str(
            r#"{"version":1,"activeId":1,"nextId":2,"tabs":[{"id":1,"sql":"select 42"}]}"#,
        )
        .unwrap();
        w.validate().unwrap();
        assert!(!w.encrypted);
        assert!(w.favorite_objects.is_empty());
        w.favorite_objects
            .push((Uuid::nil(), "public".into(), "people".into()));
        w.encrypted = true;
        let key = Aes256Gcm::new(&Aes256Gcm::generate_key(OsRng));
        let restored = unseal::<Workspace>(seal(&w, &key).unwrap(), &key).unwrap();
        assert_eq!(restored.tabs[0].sql, "select 42");
        assert_eq!(restored.favorite_objects, w.favorite_objects);
        let mut data = seal(&w, &key).unwrap();
        data.ciphertext[0] ^= 1;
        assert!(unseal::<Workspace>(data, &key).is_err());
    }
}

#[tauri::command]
pub async fn save_workspace(app: AppHandle, workspace: Workspace) -> Result<(), String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        workspace.validate()?;
        if workspace.encrypted {
            let sealed = seal(
                &workspace,
                &workspace_key(app.config().identifier.as_str(), true)?,
            )?;
            write_json(&dir, FILE_NAME, &sealed)
        } else {
            write_json(&dir, FILE_NAME, &workspace)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}
