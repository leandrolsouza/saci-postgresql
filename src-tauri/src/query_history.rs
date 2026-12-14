use crate::i18n::tr;
use std::{
    cmp::Reverse,
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::{
    database::ConnectionTarget,
    storage::{read_json, write_json},
};

const FILE: &str = "query-history.json";
const DAY_MS: u64 = 86_400_000;
const MAX_ENTRIES: usize = 2_000;
const MAX_SQL_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryConnection {
    pub(crate) profile_id: Option<Uuid>,
    pub(crate) profile_name: Option<String>,
    pub(crate) target: ConnectionTarget,
}

impl HistoryConnection {
    pub(crate) fn matches(&self, other: &Self) -> bool {
        match (self.profile_id, other.profile_id) {
            (None, None) => self.target.same_connection(&other.target),
            (a, b) => a == b,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum HistoryMode {
    Ai,
    Query,
    Explain,
    Analyze,
    Commit,
    Rollback,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum HistoryStatus {
    Success,
    Error,
    Cancelled,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: Uuid,
    connection: HistoryConnection,
    sql: String,
    elapsed_ms: u64,
    recorded_at: u64,
    mode: HistoryMode,
    status: HistoryStatus,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryHistory {
    pub(crate) retention_days: u16,
    #[serde(default)]
    pub(crate) backups: Vec<crate::backup::Record>,
    entries: Vec<Entry>,
}

impl Default for QueryHistory {
    fn default() -> Self {
        Self {
            retention_days: 30,
            backups: Vec::new(),
            entries: Vec::new(),
        }
    }
}

impl QueryHistory {
    fn prune(&mut self, now: u64) {
        self.backups.retain(|record| {
            let policy = &record.connection.target.policy;
            let days = self
                .retention_days
                .min(policy.retention_days.unwrap_or(u16::MAX));
            !policy.private && days > 0 && record.at >= now.saturating_sub(u64::from(days) * DAY_MS)
        });
        self.backups.truncate(200);
        if self.retention_days == 0 {
            self.entries.clear();
            return;
        }
        let cutoff = now.saturating_sub(u64::from(self.retention_days) * DAY_MS);
        self.entries.retain(|entry| {
            let policy = &entry.connection.target.policy;
            !policy.private
                && entry.recorded_at >= cutoff
                && policy.retention_days.is_none_or(|days| {
                    days > 0 && entry.recorded_at >= now.saturating_sub(u64::from(days) * DAY_MS)
                })
        });
        self.entries.sort_by_key(|entry| Reverse(entry.recorded_at));
        self.entries.truncate(MAX_ENTRIES);
        let mut bytes = 0;
        let keep = self
            .entries
            .iter()
            .take_while(|entry| {
                bytes += entry.sql.len();
                bytes <= MAX_SQL_BYTES
            })
            .count();
        self.entries.truncate(keep);
    }

    fn clear(&mut self, connection: Option<&HistoryConnection>) {
        self.backups
            .retain(|record| connection.is_some_and(|c| !record.connection.matches(c)));
        match connection {
            Some(connection) => self
                .entries
                .retain(|entry| !entry.connection.matches(connection)),
            None => self.entries.clear(),
        }
    }
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) async fn with_history<T: Send + 'static>(
    app: &AppHandle,
    operation: impl FnOnce(QueryHistory, &Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let lock = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join("query-history.lock"))
            .map_err(|error| error.to_string())?;
        lock.lock().map_err(|error| error.to_string())?;
        let mut history = read_json::<QueryHistory>(&directory.join(FILE))?.unwrap_or_default();
        let previous = history.entries.len() + history.backups.len();
        history.prune(now_ms());
        if history.entries.len() + history.backups.len() != previous {
            write_json(&directory, FILE, &history)?;
        }
        operation(history, &directory)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn update_policy(
    app: &AppHandle,
    id: Uuid,
    policy: crate::policy::Policy,
) -> Result<(), String> {
    with_history(app, move |mut history, directory| {
        for record in &mut history.backups {
            if record.connection.profile_id == Some(id) {
                record.connection.target.policy = policy.clone();
            }
        }
        for item in &mut history.entries {
            if item.connection.profile_id == Some(id) {
                item.connection.target.policy = policy.clone();
            }
        }
        history.prune(now_ms());
        crate::performance::maintain(directory, history.retention_days, Some((id, &policy)))?;
        write_json(directory, FILE, &history)
    })
    .await
}

pub(crate) async fn record_backup(
    app: &AppHandle,
    record: crate::backup::Record,
) -> Result<(), String> {
    with_history(app, move |mut history, directory| {
        history.backups.insert(0, record);
        history.prune(now_ms());
        write_json(directory, FILE, &history)
    })
    .await
}

pub(crate) async fn record(
    app: &AppHandle,
    connection: HistoryConnection,
    sql: String,
    elapsed_ms: u64,
    mode: HistoryMode,
    status: HistoryStatus,
) -> Result<bool, String> {
    if connection.target.policy.private || connection.target.policy.retention_days == Some(0) {
        return Ok(false);
    }
    let recorded_at = now_ms();
    with_history(app, move |mut history, directory| {
        if history.retention_days == 0 {
            return Ok(false);
        }
        if sql.len() > MAX_SQL_BYTES {
            return Err(tr(
                "The query text exceeds the available history storage.",
                "O texto da consulta excede o espaço disponível para o histórico.",
            )
            .into());
        }
        history.entries.insert(
            0,
            Entry {
                id: Uuid::new_v4(),
                connection,
                sql,
                elapsed_ms,
                recorded_at,
                mode,
                status,
            },
        );
        history.prune(now_ms());
        write_json(directory, FILE, &history).map(|_| true)
    })
    .await
}

#[tauri::command]
pub async fn list_query_history(app: AppHandle) -> Result<QueryHistory, String> {
    with_history(&app, |history, directory| {
        crate::performance::maintain(directory, history.retention_days, None)?;
        Ok(history)
    })
    .await
}

#[tauri::command]
pub async fn set_query_history_retention(
    app: AppHandle,
    retention_days: u16,
) -> Result<QueryHistory, String> {
    if retention_days > 365 {
        return Err(tr(
            "Enter a retention period between 0 and 365 days.",
            "Informe um período entre 0 e 365 dias.",
        )
        .into());
    }
    with_history(&app, move |mut history, directory| {
        history.retention_days = retention_days;
        history.prune(now_ms());
        crate::performance::maintain(directory, retention_days, None)?;
        write_json(directory, FILE, &history)?;
        Ok(history)
    })
    .await
}

#[tauri::command]
pub async fn clear_query_history(
    app: AppHandle,
    connection: Option<HistoryConnection>,
) -> Result<QueryHistory, String> {
    with_history(&app, move |mut history, directory| {
        history.clear(connection.as_ref());
        write_json(directory, FILE, &history)?;
        Ok(history)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(host: &str, profile_id: Option<Uuid>) -> HistoryConnection {
        HistoryConnection {
            profile_id,
            profile_name: None,
            target: serde_json::from_value(serde_json::json!({
                "host": host, "port": 5432, "database": "teste", "user": "teste", "tls": true,
            }))
            .unwrap(),
        }
    }

    fn entry(connection: HistoryConnection, recorded_at: u64) -> Entry {
        Entry {
            id: Uuid::new_v4(),
            connection,
            sql: "SELECT 1".into(),
            elapsed_ms: 1,
            recorded_at,
            mode: HistoryMode::Query,
            status: HistoryStatus::Success,
        }
    }

    #[test]
    fn backup_history_respects_retention_privacy_and_legacy_files() {
        let mut history: QueryHistory =
            serde_json::from_str(r#"{"retentionDays":30,"entries":[]}"#).unwrap();
        assert!(history.backups.is_empty());
        let mut source = connection("localhost", None);
        source.target.policy.retention_days = Some(1);
        for at in [DAY_MS, DAY_MS * 3] {
            history.backups.push(
                serde_json::from_value(serde_json::json!({
                    "at": at, "connection": source, "restore": false, "mode": "full",
                    "file": "qa.backup", "success": true, "count": 0
                }))
                .unwrap(),
            );
        }
        history.prune(DAY_MS * 3);
        assert_eq!(history.backups.len(), 1);
        history.backups[0].connection.target.policy.private = true;
        history.prune(DAY_MS * 3);
        assert!(history.backups.is_empty());
    }

    #[test]
    fn expires_old_entries_and_disabling_removes_recent_entries() {
        let now = DAY_MS * 10;
        let target = connection("localhost", None);
        let mut history = QueryHistory {
            retention_days: 3,
            backups: vec![],
            entries: vec![
                entry(target.clone(), now - 3 * DAY_MS),
                entry(target, now - 3 * DAY_MS - 1),
                entry(connection("localhost", None), now),
            ],
        };
        history.prune(now);
        assert_eq!(history.entries.len(), 2);
        assert_eq!(history.entries[0].recorded_at, now);
        history.retention_days = 0;
        history.prune(now);
        assert!(history.entries.is_empty());
    }

    #[test]
    fn profile_retention_only_shortens_the_global_window() {
        let mut target = connection("local", Some(Uuid::new_v4()));
        target.target.policy.retention_days = Some(1);
        let mut history = QueryHistory {
            retention_days: 5,
            backups: vec![],
            entries: vec![
                entry(target.clone(), DAY_MS),
                entry(connection("local", None), DAY_MS),
            ],
        };
        history.prune(DAY_MS * 3);
        assert_eq!(history.entries.len(), 1);
        assert!(history.entries[0].connection.profile_id.is_none());
        target.target.policy.private = true;
        history.entries.push(entry(target, DAY_MS * 3));
        history.prune(DAY_MS * 3);
        assert_eq!(history.entries.len(), 1);
    }

    #[test]
    fn clearing_a_saved_profile_preserves_other_connections_to_the_same_target() {
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let mut history = QueryHistory {
            retention_days: 30,
            backups: vec![],
            entries: vec![
                entry(connection("localhost", Some(first)), 0),
                entry(connection("localhost", Some(second)), 0),
                entry(connection("LOCALHOST", None), 0),
            ],
        };
        history.clear(Some(&connection("changed-host", Some(first))));
        assert_eq!(history.entries.len(), 2);
        history.clear(Some(&connection("localhost", None)));
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.entries[0].connection.profile_id, Some(second));
    }
}
