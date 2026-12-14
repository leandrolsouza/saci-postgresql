use crate::i18n::tr;
use std::{sync::Arc, time::Duration};

use serde::{Deserialize, Serialize};
use tauri::State;
use tokio::sync::Mutex;
use tokio_postgres::{types::ToSql, Client, Config, Row};
use uuid::Uuid;

use crate::database::{open_client, postgres_error, Session, TransactionState};

pub(crate) fn quote_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

type ClientSlot = Arc<Mutex<Option<(Arc<Client>, std::time::Instant)>>>;

pub(crate) struct CatalogConnection {
    pub(crate) config: Config,
    pub policy: crate::policy::Policy,
    pub slots: Option<Arc<tokio::sync::Semaphore>>,
    client: ClientSlot,
    data_client: ClientSlot,
}

impl CatalogConnection {
    pub(crate) fn new(config: Config, policy: &crate::policy::Policy) -> Self {
        Self {
            slots: (policy.max_sessions > 0)
                .then(|| Arc::new(tokio::sync::Semaphore::new(policy.max_sessions as usize))),
            policy: policy.clone(),
            config,
            client: Default::default(),
            data_client: Default::default(),
        }
    }

    pub(crate) async fn open_editor(&self) -> Result<Client, String> {
        open_client(&self.config).await
    }

    pub(crate) async fn has_open_transactions(&self, pids: &[i32]) -> Result<bool, String> {
        if pids.is_empty() {
            return Ok(false);
        }
        let rows = catalog_query(
            self,
            "SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = ANY($1)
             AND state IN ('idle in transaction', 'idle in transaction (aborted)') LIMIT 1",
            &[&pids],
        )
        .await?;
        Ok(!rows.is_empty())
    }

    pub(crate) async fn transaction_state(&self, pid: i32) -> TransactionState {
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let Ok(rows) = catalog_query(
                    self,
                    "SELECT state FROM pg_catalog.pg_stat_activity WHERE pid = $1",
                    &[&pid],
                )
                .await
                else {
                    return TransactionState::Unknown;
                };
                match rows.first().and_then(|row| row.get::<_, Option<&str>>(0)) {
                    Some("idle") => return TransactionState::Idle,
                    Some("idle in transaction") => return TransactionState::Open,
                    Some("idle in transaction (aborted)") => return TransactionState::Aborted,
                    // An error can reach the client before the backend transitions to idle.
                    Some("active") => tokio::time::sleep(Duration::from_millis(25)).await,
                    _ => return TransactionState::Unknown,
                }
            }
        })
        .await
        .unwrap_or_default()
    }

    async fn client(&self) -> Result<Arc<Client>, String> {
        self.bounded_client(
            &self.client,
            tr("Saci PostgreSQL - Catalog", "Saci PostgreSQL - Catálogo"),
            "-c statement_timeout=10000",
        )
        .await
    }

    pub(crate) async fn data_client(&self) -> Result<Arc<Client>, String> {
        self.bounded_client(
            &self.data_client,
            tr("Saci PostgreSQL - Data", "Saci PostgreSQL - Dados"),
            "-c statement_timeout=10000 -c default_transaction_read_only=on",
        )
        .await
    }

    async fn bounded_client(
        &self,
        slot: &ClientSlot,
        application_name: &str,
        options: &str,
    ) -> Result<Arc<Client>, String> {
        let mut current = slot.lock().await;
        if let Some((client, last)) = current.as_mut().filter(|(client, _)| !client.is_closed()) {
            *last = std::time::Instant::now();
            return Ok(Arc::clone(client));
        }

        let mut config = self.config.clone();
        config.application_name(application_name).options(options);
        let client = Arc::new(open_client(&config).await?);
        *current = Some((Arc::clone(&client), std::time::Instant::now()));
        if self.policy.idle_minutes > 0 {
            let timeout = Duration::from_secs(u64::from(self.policy.idle_minutes) * 60);
            let weak = Arc::downgrade(slot);
            let connection = Arc::downgrade(&client);
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(timeout).await;
                    let Some(slot) = weak.upgrade() else { break };
                    let mut guard = slot.lock().await;
                    let Some((active, last)) = guard.as_ref() else {
                        break;
                    };
                    if !std::sync::Weak::ptr_eq(&connection, &Arc::downgrade(active)) {
                        break;
                    }
                    if last.elapsed() >= timeout && Arc::strong_count(active) == 1 {
                        *guard = None;
                        break;
                    }
                }
            });
        }
        Ok(client)
    }
}

#[derive(Serialize)]
pub struct Schema {
    oid: u32,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    oid: u32,
    schema_oid: u32,
    name: String,
    kind: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub(crate) number: i16,
    pub(crate) name: String,
    data_type: String,
    not_null: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionCatalog {
    schemas: Vec<Schema>,
    relations: Vec<Relation>,
    search_path: Vec<String>,
    quoted_keywords: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogScope {
    pub(crate) tab_id: u32,
    pub(crate) connection_id: Uuid,
}

impl CatalogScope {
    pub(crate) async fn resolve(self, session: &Session) -> Result<Arc<CatalogConnection>, String> {
        session
            .catalog(self.tab_id, self.connection_id)
            .await
            .ok_or_else(|| {
                tr(
                    "Connect this tab to a database to browse the catalog.",
                    "Conecte esta aba a um banco para explorar o catálogo.",
                )
                .into()
            })
    }

    pub(crate) async fn resolve_idle_editor(
        self,
        session: &Session,
    ) -> Result<Arc<CatalogConnection>, String> {
        session
            .idle_editor_catalog(self.tab_id, self.connection_id)
            .await
    }
}

pub(crate) async fn catalog_query(
    catalog: &CatalogConnection,
    sql: &str,
    params: &[&(dyn ToSql + Sync)],
) -> Result<Vec<Row>, String> {
    let client = catalog.client().await?;
    tokio::time::timeout(Duration::from_secs(10), client.query(sql, params))
        .await
        .map_err(|_| {
            tr(
                "The catalog did not respond within 10 seconds.",
                "O catálogo não respondeu em 10 segundos.",
            )
        })?
        .map_err(postgres_error)
}

#[tauri::command]
pub async fn function_help(
    scope: CatalogScope,
    session: State<'_, Session>,
) -> Result<Vec<(String, String, String)>, String> {
    let catalog = scope.resolve(&session).await?;
    let rows=catalog_query(&catalog,"SELECT p.proname::text,pg_catalog.pg_get_function_arguments(p.oid),coalesce(pg_catalog.obj_description(p.oid,'pg_proc'),'')
 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='pg_catalog' AND p.prorettype <> 'pg_catalog.internal'::regtype
 AND pg_catalog.obj_description(p.oid,'pg_proc') IS NOT NULL ORDER BY p.proname,p.oid",&[]).await?;
    Ok(rows
        .iter()
        .map(|r| (r.get(0), r.get(1), r.get(2)))
        .collect())
}

#[tauri::command]
pub async fn list_schemas(
    scope: CatalogScope,
    session: State<'_, Session>,
) -> Result<Vec<Schema>, String> {
    let catalog = scope.resolve(&session).await?;
    schemas(&catalog).await
}

async fn schemas(catalog: &CatalogConnection) -> Result<Vec<Schema>, String> {
    let rows = catalog_query(
        catalog,
        "SELECT oid, nspname::text
           FROM pg_catalog.pg_namespace
          WHERE pg_catalog.has_schema_privilege(oid, 'USAGE')
            AND nspname !~ '^pg_(toast|temp)(_|$)'
          ORDER BY CASE WHEN nspname = 'public' THEN 0
                        WHEN nspname IN ('pg_catalog', 'information_schema') THEN 2
                        ELSE 1 END, nspname",
        &[],
    )
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| Schema {
            oid: row.get(0),
            name: row.get(1),
        })
        .collect())
}

#[tauri::command]
pub async fn list_relations(
    scope: CatalogScope,
    oid: u32,
    session: State<'_, Session>,
) -> Result<Vec<Relation>, String> {
    let catalog = scope.resolve(&session).await?;
    relations(&catalog, Some(oid)).await
}

async fn relations(
    catalog: &CatalogConnection,
    schema_oid: Option<u32>,
) -> Result<Vec<Relation>, String> {
    let rows = catalog_query(
        catalog,
        "SELECT c.oid, c.relnamespace, c.relname::text, c.relkind::text
           FROM pg_catalog.pg_class AS c
           JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
          WHERE ($1::oid IS NULL OR c.relnamespace = $1)
            AND c.relkind IN ('r', 'p', 'f', 'v', 'm')
            AND c.relpersistence <> 't'
            AND n.nspname !~ '^pg_(toast|temp)(_|$)'
            AND pg_catalog.has_schema_privilege(c.relnamespace, 'USAGE')
          ORDER BY c.relname",
        &[&schema_oid],
    )
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| Relation {
            oid: row.get(0),
            schema_oid: row.get(1),
            name: row.get(2),
            kind: row.get(3),
        })
        .collect())
}

#[tauri::command]
pub async fn search_columns(
    scope: CatalogScope,
    term: String,
    session: State<'_, Session>,
) -> Result<Vec<(u32, String)>, String> {
    let catalog = scope.resolve(&session).await?;
    let rows = catalog_query(
        &catalog,
        "SELECT c.oid, a.attname::text
           FROM pg_catalog.pg_attribute a
           JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE a.attnum > 0 AND NOT a.attisdropped
            AND c.relkind IN ('r', 'p', 'f', 'v', 'm') AND c.relpersistence <> 't'
            AND n.nspname !~ '^pg_(toast|temp)(_|$)'
            AND pg_catalog.has_schema_privilege(c.relnamespace, 'USAGE')
            AND pg_catalog.strpos(pg_catalog.lower(a.attname::text), pg_catalog.lower($1)) > 0
          ORDER BY (n.nspname IN ('pg_catalog', 'information_schema')),
                   pg_catalog.lower(a.attname::text) = pg_catalog.lower($1) DESC,
                   n.nspname, c.relname, a.attnum LIMIT 101",
        &[&term],
    )
    .await?;
    Ok(rows.iter().map(|row| (row.get(0), row.get(1))).collect())
}

#[tauri::command]
pub async fn list_columns(
    scope: CatalogScope,
    oid: u32,
    session: State<'_, Session>,
) -> Result<Vec<Column>, String> {
    let catalog = scope.resolve(&session).await?;
    columns(&catalog, oid).await
}

pub(crate) async fn columns(catalog: &CatalogConnection, oid: u32) -> Result<Vec<Column>, String> {
    let rows = catalog_query(
        catalog,
        "SELECT a.attnum, a.attname::text,
                pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
           FROM pg_catalog.pg_attribute AS a
           JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
          WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
            AND c.relkind IN ('r', 'p', 'f', 'v', 'm')
            AND c.relpersistence <> 't'
            AND pg_catalog.has_schema_privilege(c.relnamespace, 'USAGE')
          ORDER BY a.attnum",
        &[&oid],
    )
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| Column {
            number: row.get(0),
            name: row.get(1),
            data_type: row.get(2),
            not_null: row.get(3),
        })
        .collect())
}

#[tauri::command]
pub async fn completion_catalog(
    scope: CatalogScope,
    session: State<'_, Session>,
) -> Result<CompletionCatalog, String> {
    let catalog = scope.resolve(&session).await?;
    let config = catalog_query(
        &catalog,
        "SELECT pg_catalog.current_schemas(true)::text[],
                ARRAY(SELECT word FROM pg_catalog.pg_get_keywords() WHERE catcode <> 'U')",
        &[],
    );
    let (schemas, relations, config) =
        futures_util::try_join!(schemas(&catalog), relations(&catalog, None), config)?;
    Ok(CompletionCatalog {
        schemas,
        relations,
        search_path: config[0].get(0),
        quoted_keywords: config[0].get(1),
    })
}
