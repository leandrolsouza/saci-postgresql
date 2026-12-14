use crate::{
    catalog::CatalogScope,
    database::Session,
    i18n::tr,
    policy::Policy,
    query_history::{now_ms, with_history, HistoryConnection},
    storage::{read_json, write_json},
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use tauri::{AppHandle, State};
use uuid::Uuid;

const INDEX: &str = "index.json";
const DAY: u64 = 86_400_000;
const MAX_CAPTURES: usize = 120;
const MAX_BYTES: u64 = 256 * 1024 * 1024;

// Only counters cross the storage boundary. SQL is resolved from the live report.
#[derive(Serialize, Deserialize)]
pub struct Counter {
    id: String,
    userid: u32,
    top: bool,
    since: Option<String>,
    calls: u64,
    total: f64,
    reads: u64,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    connection: HistoryConnection,
    at: u64,
    file: Uuid,
    bytes: u64,
}

impl Entry {
    fn matches(&self, source: &HistoryConnection) -> bool {
        self.connection.profile_id == source.profile_id
            && self.connection.target.same_connection(&source.target)
    }

    fn name(&self) -> String {
        format!("{}.json", self.file)
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Save { at: u64, rows: Vec<Counter> },
    Load { times: [u64; 4] },
    Clear,
    List,
}

#[derive(Serialize)]
pub struct History {
    enabled: bool,
    times: Vec<u64>,
    samples: Vec<Vec<Counter>>,
}

fn days(source: &HistoryConnection, global: u16) -> u16 {
    let policy = &source.target.policy;
    if policy.private {
        0
    } else {
        global.min(policy.retention_days.unwrap_or(global))
    }
}

fn prune(
    dir: &Path,
    entries: &mut Vec<Entry>,
    global: u16,
    now: u64,
    clear: Option<&HistoryConnection>,
    changed: bool,
) -> Result<(), String> {
    entries.sort_by_key(|e| std::cmp::Reverse(e.at));
    let mut bytes = 0;
    let mut removed = vec![];
    let mut counts: Vec<(HistoryConnection, usize)> = vec![];
    entries.retain(|e| {
        let limit = days(&e.connection, global);
        let count = match counts.iter_mut().find(|(c, _)| e.matches(c)) {
            Some((_, n)) => {
                *n += 1;
                *n
            }
            None => {
                counts.push((e.connection.clone(), 1));
                1
            }
        };
        if limit == 0
            || now.saturating_sub(e.at) > DAY * u64::from(limit)
            || clear.is_some_and(|c| e.matches(c))
            || count > MAX_CAPTURES
            || bytes + e.bytes > MAX_BYTES
        {
            removed.push(e.name());
            false
        } else {
            bytes += e.bytes;
            true
        }
    });
    if changed || !removed.is_empty() {
        write_json(dir, INDEX, entries)?;
        for name in removed {
            if let Err(e) = fs::remove_file(dir.join(name)) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(e.to_string());
                }
            }
        }
    }
    Ok(())
}

// Called under the same cross-process lock as query history and retention changes.
pub(crate) fn maintain(
    root: &Path,
    global: u16,
    update: Option<(Uuid, &Policy)>,
) -> Result<(), String> {
    let dir = root.join("performance");
    let mut entries: Vec<Entry> = read_json(&dir.join(INDEX))?.unwrap_or_default();
    let mut changed = false;
    if let Some((id, policy)) = update {
        for e in &mut entries {
            if e.connection.profile_id == Some(id) {
                e.connection.target.policy = policy.clone();
                changed = true;
            }
        }
    }
    prune(&dir, &mut entries, global, now_ms(), None, changed)
}

fn access(
    root: &Path,
    source: HistoryConnection,
    global: u16,
    action: Action,
) -> Result<History, String> {
    let dir = root.join("performance");
    let mut entries: Vec<Entry> = read_json(&dir.join(INDEX))?.unwrap_or_default();
    let now = now_ms();
    let enabled = days(&source, global) > 0;
    let clear = matches!(action, Action::Clear).then_some(&source);
    let mut changed = false;
    if enabled {
        if let Action::Save { at, ref rows } = action {
            if rows.len() > 10000
                || at > now + 60_000
                || rows.iter().any(|r| {
                    r.id.parse::<i64>().is_err()
                        || r.since.as_ref().is_some_and(|s| s.len() > 64)
                        || !r.total.is_finite()
                        || r.total < 0.
                })
            {
                return Err(tr("Invalid sample.", "Captura inválida.").into());
            }
            if !entries.iter().any(|e| e.matches(&source) && e.at == at) {
                let mut entry = Entry {
                    connection: source.clone(),
                    at,
                    file: Uuid::new_v4(),
                    bytes: 0,
                };
                write_json(&dir, &entry.name(), rows)?;
                entry.bytes = fs::metadata(dir.join(entry.name()))
                    .map_err(|e| e.to_string())?
                    .len();
                entries.push(entry);
                changed = true;
            }
        }
    }
    prune(&dir, &mut entries, global, now, clear, changed)?;
    entries.retain(|e| {
        enabled
            && e.matches(&source)
            && now.saturating_sub(e.at) <= u64::from(days(&source, global)) * DAY
    });
    let mut samples = vec![];
    if let Action::Load { times } = action {
        let missing = || tr("Sample unavailable.", "Captura indisponível.").to_string();
        for time in times {
            let entry = entries.iter().find(|e| e.at == time).ok_or_else(missing)?;
            samples.push(read_json(&dir.join(entry.name()))?.ok_or_else(missing)?);
        }
    }
    Ok(History {
        enabled,
        times: entries.iter().map(|e| e.at).collect(),
        samples,
    })
}

#[tauri::command]
pub async fn performance_history(
    app: AppHandle,
    scope: CatalogScope,
    action: Action,
    session: State<'_, Session>,
) -> Result<History, String> {
    let source = session
        .history_source(&scope)
        .await
        .ok_or_else(|| tr("Connection unavailable.", "Conexão indisponível.").to_string())?;
    with_history(&app, move |history, dir| {
        access(dir, source, history.retention_days, action)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(database: &str) -> HistoryConnection {
        HistoryConnection {
            profile_id: None,
            profile_name: None,
            target: serde_json::from_value(serde_json::json!({
                "host": "localhost", "port": 5432, "database": database, "user": "reader", "tls": true
            })).unwrap(),
        }
    }

    fn save(at: u64, calls: u64) -> Action {
        serde_json::from_value(serde_json::json!({
            "kind":"save", "at":at, "rows":[{
                "id":"9223372036854775806", "userid":10, "top":true, "since":null,
                "calls":calls, "reads":2, "total":10.0, "sql":"must never persist"
            }]
        }))
        .unwrap()
    }

    #[test]
    fn reload_and_clear_are_scoped_to_connection_and_profile() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let now = now_ms();
        let a = source("sales");
        let b = source("inventory");
        let mut other = a.clone();
        other.profile_id = Some(Uuid::new_v4());
        for i in 0..4 {
            access(root, a.clone(), 30, save(now - 3 + i, i)).unwrap();
        }
        let times = [now - 3, now - 2, now - 1, now];
        let loaded = access(root, a.clone(), 30, Action::Load { times }).unwrap();
        assert_eq!(
            loaded
                .samples
                .iter()
                .map(|s| s[0].calls)
                .collect::<Vec<_>>(),
            vec![0, 1, 2, 3]
        );
        assert!(access(root, b.clone(), 30, Action::Load { times }).is_err());
        assert!(access(root, other, 30, Action::List)
            .unwrap()
            .times
            .is_empty());
        access(root, b.clone(), 30, save(now, 50)).unwrap();
        for f in fs::read_dir(root.join("performance")).unwrap() {
            assert!(!fs::read_to_string(f.unwrap().path())
                .unwrap()
                .contains("must never persist"));
        }
        access(root, a.clone(), 30, Action::Clear).unwrap();
        assert!(access(root, a, 30, Action::List).unwrap().times.is_empty());
        assert_eq!(access(root, b, 30, Action::List).unwrap().times, vec![now]);
        assert_eq!(fs::read_dir(root.join("performance")).unwrap().count(), 2);
    }

    #[test]
    fn expiration_and_privacy_remove_snapshots() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let now = now_ms();
        let mut a = source("sales");
        let id = Uuid::new_v4();
        a.profile_id = Some(id);
        a.target.policy.retention_days = Some(1);
        assert!(access(root, a.clone(), 30, save(now - 2 * DAY, 1))
            .unwrap()
            .times
            .is_empty());
        access(root, a.clone(), 30, save(now, 2)).unwrap();
        a.target.policy.private = true;
        maintain(root, 30, Some((id, &a.target.policy))).unwrap();
        assert!(!access(root, a.clone(), 30, save(now, 3)).unwrap().enabled);
        a.target.policy.private = false;
        assert!(access(root, a.clone(), 30, Action::List)
            .unwrap()
            .times
            .is_empty());
        access(root, a.clone(), 30, save(now, 4)).unwrap();
        maintain(root, 0, None).unwrap();
        assert!(!access(root, a, 0, save(now, 5)).unwrap().enabled);
        assert_eq!(fs::read_dir(root.join("performance")).unwrap().count(), 1);
    }
}
