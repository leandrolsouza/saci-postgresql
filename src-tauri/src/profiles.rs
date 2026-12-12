use crate::i18n::tr;
use std::{fs, path::PathBuf};

use keyring::Entry;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::{
    database::{
        check_connection, connect_with_options, ConnectionInfo, ConnectionOptions,
        ConnectionTarget, Session,
    },
    storage::{read_json, write_json},
};

const FILE_NAME: &str = "connection-profiles.json";

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ProfileColor {
    Blue,
    Green,
    Amber,
    Red,
    Purple,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredProfile {
    id: Uuid,
    name: String,
    target: ConnectionTarget,
    credential_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<ProfileColor>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct ProfileFile {
    profiles: Vec<StoredProfile>,
    cleanup: Vec<Uuid>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSummary {
    id: Uuid,
    name: String,
    target: ConnectionTarget,
    has_password: bool,
    color: Option<ProfileColor>,
}

impl ProfileFile {
    fn summaries(self) -> Vec<ProfileSummary> {
        self.profiles
            .into_iter()
            .map(|profile| ProfileSummary {
                id: profile.id,
                name: profile.name,
                target: profile.target,
                has_password: profile.credential_id.is_some(),
                color: profile.color,
            })
            .collect()
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "value", rename_all = "camelCase")]
enum PasswordUpdate {
    Keep,
    Replace(String),
    Remove,
}

#[derive(Deserialize)]
pub struct ProfileDraft {
    id: Option<Uuid>,
    name: String,
    target: ConnectionTarget,
    password: PasswordUpdate,
    color: Option<ProfileColor>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileChange {
    profiles: Vec<ProfileSummary>,
    selected_id: Option<Uuid>,
    warning: Option<&'static str>,
}

struct ProfileStorage {
    dir: PathBuf,
    service: String,
}

impl ProfileStorage {
    fn read(&self) -> Result<ProfileFile, String> {
        read_json(&self.dir.join(FILE_NAME)).map(Option::unwrap_or_default)
    }

    fn write(&self, file: &ProfileFile) -> Result<(), String> {
        write_json(&self.dir, FILE_NAME, file)
    }

    fn entry(&self, id: Uuid) -> Result<Entry, String> {
        if !cfg!(any(
            target_os = "windows",
            target_os = "macos",
            target_os = "linux"
        )) {
            return Err(tr(
                "The system keychain is unavailable on this platform.",
                "O cofre do sistema não está disponível nesta plataforma.",
            )
            .into());
        }
        Entry::new(&self.service, &id.to_string()).map_err(|_| {
            tr(
                "Could not access the system keychain.",
                "Não foi possível acessar o cofre do sistema.",
            )
            .into()
        })
    }

    fn cleanup(&self, file: &mut ProfileFile) -> Option<&'static str> {
        let previous_count = file.cleanup.len();
        file.cleanup.retain(|&id| {
            let Ok(entry) = self.entry(id) else {
                return true;
            };
            !matches!(
                entry.delete_credential(),
                Ok(()) | Err(keyring::Error::NoEntry)
            )
        });
        if file.cleanup.len() != previous_count {
            // A retry also treats an already deleted credential as success.
            let _ = self.write(file);
        }
        (!file.cleanup.is_empty()).then_some(
            tr("The keychain could not remove an old password. Saci will try again the next time you change a profile.", "O cofre não pôde remover uma senha antiga. O Saci tentará novamente na próxima alteração de perfil."),
        )
    }
}

async fn with_profiles<T: Send + 'static>(
    app: &AppHandle,
    operation: impl FnOnce(ProfileStorage) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let storage = ProfileStorage {
        dir: app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?,
        service: app.config().identifier.clone(),
    };
    tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&storage.dir).map_err(|error| error.to_string())?;
        let lock = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(storage.dir.join("connection-profiles.lock"))
            .map_err(|error| error.to_string())?;
        lock.lock().map_err(|error| error.to_string())?;
        operation(storage)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_profiles(app: AppHandle) -> Result<Vec<ProfileSummary>, String> {
    with_profiles(&app, |storage| Ok(storage.read()?.summaries())).await
}

#[tauri::command]
pub async fn save_profile(
    app: AppHandle,
    mut draft: ProfileDraft,
) -> Result<ProfileChange, String> {
    draft.target.normalize()?;
    draft.name = draft.name.trim().to_owned();
    if draft.name.is_empty() {
        return Err(tr("Enter a profile name.", "Informe um nome para o perfil.").into());
    }

    let policy = draft.target.policy.clone();
    let mut change=with_profiles(&app, move |storage| {
        let mut saved = storage.read()?;
        let index = match draft.id {
            Some(id) => Some(saved.profiles.iter().position(|profile| profile.id == id)
                .ok_or(tr("The selected profile no longer exists.", "O perfil selecionado não existe mais."))?),
            None => None,
        };
        let id = draft.id.unwrap_or_else(Uuid::new_v4);
        if saved.profiles.iter().any(|profile| profile.id != id && profile.name.eq_ignore_ascii_case(&draft.name)) {
            return Err(tr("A profile with this name already exists.", "Já existe um perfil com esse nome.").into());
        }
        let old = index.map(|index| &saved.profiles[index]);
        let old_credential = old.and_then(|profile| profile.credential_id);
        let mut staged = None;
        let credential_id = match draft.password {
            PasswordUpdate::Keep => {
                if old.is_some_and(|profile| profile.credential_id.is_some() && !profile.target.same_endpoint(&draft.target)) {
                    return Err(tr("When changing connection details, enter the password again or remove the saved password.", "Ao alterar os dados da conexão, informe a senha novamente ou remova a senha salva.").into());
                }
                old_credential
            }
            PasswordUpdate::Remove => None,
            PasswordUpdate::Replace(password) => {
                if password.is_empty() {
                    return Err(tr("Enter the new password or choose to remove the saved password.", "Informe a nova senha ou escolha remover a senha salva.").into());
                }
                let credential = Uuid::new_v4();
                let entry = storage.entry(credential)?;
                // Record the staged entry before writing to the vault so interrupted writes can be cleaned up.
                saved.cleanup.push(credential);
                storage.write(&saved)?;
                if entry.set_password(&password).is_err() {
                    storage.cleanup(&mut saved);
                    return Err(tr("Could not store the password in the system keychain.", "Não foi possível guardar a senha no cofre do sistema.").into());
                }
                staged = Some(credential);
                staged
            }
        };

        let mut updated = saved.clone();
        updated.cleanup.retain(|id| Some(*id) != staged);
        if let Some(old_id) = old_credential.filter(|id| Some(*id) != credential_id) {
            updated.cleanup.push(old_id);
        }
        let profile = StoredProfile { id, name: draft.name, target: draft.target, credential_id, color: draft.color };
        if let Some(index) = index {
            updated.profiles[index] = profile;
        } else {
            updated.profiles.push(profile);
        }
        if let Err(error) = storage.write(&updated) {
            storage.cleanup(&mut saved);
            return Err(error);
        }
        let warning = storage.cleanup(&mut updated);
        Ok(ProfileChange { profiles: updated.summaries(), selected_id: Some(id), warning })
    }).await?;
    if let Some(id) = change.selected_id {
        if crate::query_history::update_policy(&app, id, policy)
            .await
            .is_err()
        {
            change.warning = Some(tr(
                "Could not update history.",
                "Não foi possível atualizar o histórico.",
            ));
        }
    }
    Ok(change)
}

#[tauri::command]
pub async fn delete_profile(app: AppHandle, profile_id: Uuid) -> Result<ProfileChange, String> {
    with_profiles(&app, move |storage| {
        let mut saved = storage.read()?;
        if let Some(index) = saved
            .profiles
            .iter()
            .position(|profile| profile.id == profile_id)
        {
            if let Some(id) = saved.profiles.remove(index).credential_id {
                saved.cleanup.push(id);
            }
            storage.write(&saved)?;
        }
        let warning = storage.cleanup(&mut saved);
        Ok(ProfileChange {
            profiles: saved.summaries(),
            selected_id: None,
            warning,
        })
    })
    .await
}

#[tauri::command]
pub async fn connect_profile(
    app: AppHandle,
    session: State<'_, Session>,
    tab_id: u32,
    profile_id: Uuid,
) -> Result<ConnectionInfo, String> {
    let (options, profile_name) =
        profile_connection(&app, profile_id, None, PasswordUpdate::Keep).await?;
    connect_with_options(tab_id, options, Some((profile_id, profile_name)), &session).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    profile_id: Option<Uuid>,
    target: Option<ConnectionTarget>,
    password: PasswordUpdate,
}

#[tauri::command]
pub async fn test_connection(app: AppHandle, request: ConnectionTest) -> Result<(), String> {
    let options = match request.profile_id {
        Some(id) => {
            profile_connection(&app, id, request.target, request.password)
                .await?
                .0
        }
        None => ConnectionOptions {
            target: request.target.ok_or(tr(
                "Enter the connection details.",
                "Informe os dados da conexão.",
            ))?,
            password: match request.password {
                PasswordUpdate::Replace(value) => value,
                PasswordUpdate::Keep | PasswordUpdate::Remove => String::new(),
            },
        },
    };
    check_connection(options).await
}

async fn profile_connection(
    app: &AppHandle,
    profile_id: Uuid,
    target: Option<ConnectionTarget>,
    password: PasswordUpdate,
) -> Result<(ConnectionOptions, String), String> {
    with_profiles(app, move |storage| {
        let profile = storage
            .read()?
            .profiles
            .into_iter()
            .find(|profile| profile.id == profile_id)
            .ok_or(tr("The selected profile no longer exists.", "O perfil selecionado não existe mais."))?;
        let password = match (password, profile.credential_id) {
            (PasswordUpdate::Replace(value), _) => value,
            (PasswordUpdate::Remove, _) | (PasswordUpdate::Keep, None) => String::new(),
            (PasswordUpdate::Keep, Some(id)) => match storage.entry(id)?.get_password() {
                Ok(password) => password,
                Err(keyring::Error::NoEntry) => return Err(
                    tr("The profile password is missing from the keychain. Edit the profile to save it again.", "A senha do perfil não está no cofre. Edite o perfil para guardá-la novamente.")
                        .into(),
                ),
                Err(_) => return Err(tr("Could not read the password from the system keychain.", "Não foi possível ler a senha no cofre do sistema.").into()),
            },
        };
        Ok((
            ConnectionOptions {
                target: target.unwrap_or(profile.target),
                password,
            },
            profile.name,
        ))
    })
    .await
}
