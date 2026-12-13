mod guard;
mod provider;

use crate::{
    catalog::CatalogScope,
    database::{self, Session},
    i18n::tr,
    storage, workspace,
};
use provider::Provider;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf, time::Duration};
use tauri::{ipc::Channel, AppHandle, Manager, State, WebviewWindow};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

#[derive(Default)]
pub struct Jobs(Mutex<HashMap<Uuid, oneshot::Sender<()>>>);
impl Jobs {
    async fn start(&self, id: Uuid) -> Result<oneshot::Receiver<()>, String> {
        let (tx, rx) = oneshot::channel();
        let mut map = self.0.lock().await;
        if map.contains_key(&id) {
            return Err("Duplicate request".into());
        }
        map.insert(id, tx);
        Ok(rx)
    }
}
#[tauri::command]
pub async fn ai_cancel(id: Uuid, jobs: State<'_, Jobs>) -> Result<(), String> {
    if let Some(tx) = jobs.0.lock().await.remove(&id) {
        let _ = tx.send(());
    }
    Ok(())
}
fn cancelled() -> String {
    tr("Cancelled", "Cancelado").into()
}

fn provider_key_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| provider::vault_error())?
        .join("ai-provider-keys"))
}

#[tauri::command]
pub async fn ai_key(app: AppHandle, provider: Provider, key: String) -> Result<(), String> {
    let dir = provider_key_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || provider.store(&dir, key))
        .await
        .map_err(|_| provider::vault_error())?
}
#[tauri::command]
pub async fn ai_models(
    app: AppHandle,
    provider: Provider,
    key: Option<String>,
) -> Result<Vec<String>, String> {
    provider.models(&provider_key_dir(&app)?, key).await
}
#[tauri::command]
pub async fn ai_chat(
    app: AppHandle,
    id: Uuid,
    provider: Provider,
    prompt: String,
    local_only: bool,
    channel: Channel<String>,
    jobs: State<'_, Jobs>,
) -> Result<provider::Usage, String> {
    let dir = provider_key_dir(&app)?;
    let stop = jobs.start(id).await?;
    let res = tokio::select! {
    biased;
    _=stop=>Err(cancelled()),
    result=provider.chat(&dir,prompt,local_only,channel)=>result,
    };
    jobs.0.lock().await.remove(&id);
    res
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    scope: CatalogScope,
    sql: String,
    rows: usize,
    seconds: u32,
    record: bool,
}
#[derive(Serialize, Debug)]
pub struct Grid {
    columns: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    truncated: bool,
}

async fn read(client: &tokio_postgres::Client, sql: &str, limit: usize) -> Result<Grid, String> {
    use futures_util::{pin_mut, TryStreamExt};
    use tokio_postgres::SimpleQueryMessage::*;
    let mut grid = Grid {
        columns: vec![],
        rows: vec![],
        truncated: false,
    };
    let mut bytes = 0;
    let stream = client
        .simple_query_raw(sql)
        .await
        .map_err(database::postgres_error)?;
    pin_mut!(stream);
    while let Some(message) = stream.try_next().await.map_err(database::postgres_error)? {
        match message {
            RowDescription(cols) => {
                grid.columns = cols.iter().map(|c| c.name().to_owned()).collect()
            }
            Row(row) => {
                if grid.rows.len() == limit {
                    grid.truncated = true;
                    break;
                }
                let cells: Vec<Option<String>> = (0..row.len())
                    .map(|i| row.get(i).map(str::to_owned))
                    .collect();
                bytes += cells
                    .iter()
                    .map(|c| c.as_ref().map_or(0, String::len) + 8)
                    .sum::<usize>();
                if bytes > database::MAX_RESULT_BYTES {
                    grid.truncated = true;
                    break;
                }
                grid.rows.push(cells)
            }
            _ => {}
        }
    }
    Ok(grid)
}
async fn execute(
    req: Request,
    session: &Session,
    mut stop: oneshot::Receiver<()>,
) -> Result<Grid, String> {
    let catalog = req.scope.resolve(session).await?;
    let rows = req.rows.clamp(1, 5000);
    let sql = guard::bounded(&req.sql, rows)?;
    let mut timeout = req.seconds.clamp(1, 120);
    if catalog.policy.timeout_seconds > 0 {
        timeout = timeout.min(catalog.policy.timeout_seconds)
    }
    let _permit = catalog
        .slots
        .as_ref()
        .map(|s| s.try_acquire())
        .transpose()
        .map_err(|_| tr("Session limit reached", "Limite de sessões atingido"))?;
    let client = tokio::select! {_= &mut stop=>return Err(cancelled()),c=catalog.open_editor()=>c?};
    let run = async {
        client.batch_execute(&format!("BEGIN READ ONLY; SET LOCAL statement_timeout = {}; SET LOCAL search_path = pg_catalog; SET LOCAL standard_conforming_strings = on",timeout*1000)).await.map_err(database::postgres_error)?;
        // Extended protocol rejects multiple statements before the text-mode read.
        client
            .prepare(&sql)
            .await
            .map_err(database::postgres_error)?;
        read(&client, &sql, rows).await
    };
    let result = tokio::select! {
    _=stop=>Err(cancelled()),
    _=tokio::time::sleep(Duration::from_secs(timeout as u64))=>Err(tr("Time limit reached","Tempo limite atingido").into()),
    r=run=>return r
    };
    let _ = database::send_cancel(&client.cancel_token()).await;
    result
}
#[tauri::command]
pub async fn ai_query(
    app: AppHandle,
    id: Uuid,
    request: Request,
    jobs: State<'_, Jobs>,
    session: State<'_, Session>,
) -> Result<Grid, String> {
    let stop = jobs.start(id).await?;
    use crate::query_history::{self, HistoryMode, HistoryStatus};
    let source = if request.record {
        session.history_source(&request.scope).await
    } else {
        None
    };
    let sql = request.sql.clone();
    let start = std::time::Instant::now();
    let res = execute(request, &session, stop).await;
    jobs.0.lock().await.remove(&id);
    if let Some(connection) = source {
        let status = match &res {
            Ok(_) => HistoryStatus::Success,
            Err(e) if e == &cancelled() => HistoryStatus::Cancelled,
            Err(_) => HistoryStatus::Error,
        };
        query_history::record(
            &app,
            connection,
            sql,
            start.elapsed().as_millis() as u64,
            HistoryMode::Ai,
            status,
        )
        .await?;
    }
    res
}

static HISTORY: Mutex<()> = Mutex::const_new(());
#[tauri::command]
pub async fn ai_history(app: AppHandle, id: Uuid, save: Option<String>) -> Result<String, String> {
    let _lock = HISTORY.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let file = format!("ai-{id}.json");
        let path = dir.join(&file);
        let service = format!("{}.ai.history", app.config().identifier);
        if let Some(content) = save {
            if content.is_empty() {
                if path.exists() {
                    std::fs::remove_file(path).map_err(|e| e.to_string())?;
                }
            } else {
                if content.len() > 2_000_000 {
                    return Err(tr("Chat too large", "Conversa muito grande").into());
                }
                let data = workspace::seal(&content, &workspace::workspace_key(&service, true)?)?;
                storage::write_json(&dir, &file, &data)?;
            }
            return Ok(String::new());
        }
        match storage::read_json(&path)? {
            Some(data) => workspace::unseal(data, &workspace::workspace_key(&service, false)?),
            None => Ok(String::new()),
        }
    })
    .await
    .map_err(|_| provider::vault_error())?
}
#[tauri::command]
pub async fn ai_export(window: WebviewWindow, content: String) -> Result<bool, String> {
    let Some(path) = crate::tools::choose(window, "md", true).await? else {
        return Ok(false);
    };
    tokio::fs::write(path, content)
        .await
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn isolated_read_limit_and_cancel() {
        let config = database::qa_config();
        let db = database::open_client(&config).await.unwrap();
        let session = Session::default();
        let options = serde_json::from_value(json!({
            "host":"127.0.0.1","database":"saci_qa","user":"postgres","tls":false,
            "port":config.get_ports()[0],"password":std::env::var("SACI_QA_PASSWORD").unwrap()
        }))
        .unwrap();
        let info = database::connect_with_options(1, options, None, &session)
            .await
            .unwrap();
        let id = serde_json::to_value(info).unwrap()["id"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        let request = |sql: &str| Request {
            scope: CatalogScope {
                tab_id: 1,
                connection_id: id,
            },
            sql: sql.into(),
            rows: 1,
            seconds: 10,
            record: false,
        };
        let (_tx, rx) = oneshot::channel();
        let grid = execute(request("select 1 as n union all select 2"), &session, rx)
            .await
            .unwrap();
        assert_eq!(grid.columns, ["n"]);
        assert_eq!(grid.rows, vec![vec![Some("1".into())]]);
        assert!(grid.truncated);

        let table = format!("public.ai_check_{}", Uuid::new_v4().simple());
        db.batch_execute(&format!("CREATE TABLE {table}(x int)"))
            .await
            .unwrap();
        db.batch_execute(&format!(
            "BEGIN; LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE"
        ))
        .await
        .unwrap();
        let (tx, rx) = oneshot::channel();
        let start = std::time::Instant::now();
        let cancel = async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let _ = tx.send(());
        };
        let (_, result) = tokio::join!(
            cancel,
            execute(request(&format!("select * from {table}")), &session, rx)
        );
        db.batch_execute(&format!("ROLLBACK; DROP TABLE {table}"))
            .await
            .unwrap();
        assert_eq!(result.unwrap_err(), cancelled());
        assert!(start.elapsed() < Duration::from_secs(6));
    }
}
