use crate::i18n::tr;
use crate::parameters::{self, Parameter};
use std::collections::HashMap;
use std::error::Error;
use std::sync::Arc;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use futures_util::{pin_mut, TryStreamExt};
use postgres_native_tls::MakeTlsConnector;
use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, State};
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_postgres::{
    config::SslMode,
    error::SqlState,
    tls::MakeTlsConnect,
    types::{Kind, Type},
    CancelToken, Client, Config, SimpleQueryMessage, Socket,
};
use uuid::Uuid;

use crate::csv_export::{CsvBuilder, CsvResult};
use crate::query_history::{self, HistoryConnection, HistoryMode, HistoryStatus};
use crate::relation_data::{query_edit_target, QueryEditTarget, VALUE_CONTEXT_SQL};

const MAX_ROWS: usize = 500;
pub(crate) const MAX_RESULT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub struct Session(Mutex<HashMap<u32, TabConnection>>);

enum TabConnection {
    Connecting,
    Connected(EditorTab),
}

struct EditorTab {
    info: ConnectionInfo,
    client: Option<Arc<Client>>,
    reusable: bool,
    last_used: Instant,
    backend_pid: i32,
    catalog: Arc<crate::catalog::CatalogConnection>,
    active: Option<EditorActivity>,
    csv: Option<TabCsvResults>,
    _permit: Option<tokio::sync::OwnedSemaphorePermit>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    version: String,
    schema: Option<String>,
    encoding: String,
    id: Uuid,
    target: ConnectionTarget,
    pub(crate) profile_name: Option<String>,
    #[serde(skip)]
    profile_id: Option<Uuid>,
}

impl ConnectionInfo {
    fn history_connection(&self) -> HistoryConnection {
        HistoryConnection {
            profile_id: self.profile_id,
            profile_name: self.profile_name.clone(),
            target: self.target.clone(),
        }
    }
}

impl TabConnection {
    fn busy(&self) -> bool {
        match self {
            Self::Connecting => true,
            Self::Connected(tab) => tab.active.is_some(),
        }
    }
}

struct TabCsvResults {
    id: Uuid,
    statements: Vec<Option<Arc<CsvResult>>>,
}

type CancelReply = oneshot::Sender<Result<bool, String>>;

struct ActiveQuery {
    id: Uuid,
    cancel: mpsc::Sender<CancelReply>,
}

enum EditorActivity {
    Query(ActiveQuery),
    Transaction,
}

impl Session {
    pub(crate) async fn idle_editor_catalog(
        &self,
        tab_id: u32,
        connection_id: Uuid,
    ) -> Result<Arc<crate::catalog::CatalogConnection>, String> {
        let (catalog, pid) = {
            let tabs = self.0.lock().await;
            match tabs.get(&tab_id) {
                Some(TabConnection::Connected(tab))
                    if tab.info.id == connection_id
                        && tab.active.is_none()
                        && tab.client.as_ref().is_some_and(|c| !c.is_closed()) =>
                {
                    (Arc::clone(&tab.catalog), tab.backend_pid)
                }
                _ => {
                    return Err(tr(
                        "The session that produced the result is unavailable or busy.",
                        "A sessão que gerou o resultado está indisponível ou ocupada.",
                    )
                    .into())
                }
            }
        };
        if catalog.transaction_state(pid).await != TransactionState::Idle {
            return Err(tr(
                "Finish the query transaction before editing the result.",
                "Encerre a transação da consulta antes de editar o resultado.",
            )
            .into());
        }
        Ok(catalog)
    }

    pub(crate) async fn history_source(
        &self,
        scope: &crate::catalog::CatalogScope,
    ) -> Option<HistoryConnection> {
        match self.0.lock().await.get(&scope.tab_id) {
            Some(TabConnection::Connected(tab)) if tab.info.id == scope.connection_id => {
                Some(tab.info.history_connection())
            }
            _ => None,
        }
    }

    pub(crate) async fn catalog(
        &self,
        tab_id: u32,
        connection_id: Uuid,
    ) -> Option<Arc<crate::catalog::CatalogConnection>> {
        let tabs = self.0.lock().await;
        match tabs.get(&tab_id) {
            Some(TabConnection::Connected(tab)) if tab.info.id == connection_id => {
                Some(Arc::clone(&tab.catalog))
            }
            _ => None,
        }
    }

    pub(crate) async fn csv_result(
        &self,
        tab_id: u32,
        result_id: Uuid,
        statement_index: usize,
    ) -> Option<Arc<CsvResult>> {
        let tabs = self.0.lock().await;
        let TabConnection::Connected(tab) = tabs.get(&tab_id)? else {
            return None;
        };
        let csv = tab.csv.as_ref().filter(|csv| csv.id == result_id)?;
        csv.statements.get(statement_index)?.clone()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionOptions {
    #[serde(flatten)]
    pub(crate) target: ConnectionTarget,
    pub(crate) password: String,
}

impl ConnectionOptions {
    fn into_config(mut self) -> Result<(ConnectionTarget, Config), String> {
        self.target.normalize()?;
        let target = self.target;
        let mut config = Config::new();
        config
            .host(&target.host)
            .port(target.port)
            .dbname(&target.database)
            .user(&target.user)
            .application_name("Saci PostgreSQL")
            .ssl_mode(if target.tls {
                SslMode::Require
            } else {
                SslMode::Disable
            });
        let mut options = String::new();
        if target.policy.read_only {
            options.push_str("-c default_transaction_read_only=on ");
        }
        if target.policy.timeout_seconds > 0 {
            options.push_str(&format!(
                "-c statement_timeout={}",
                target.policy.timeout_seconds * 1000
            ));
        }
        if !options.is_empty() {
            config.options(options.trim());
        }
        if !self.password.is_empty() {
            config.password(&self.password);
        }
        Ok((target, config))
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionTarget {
    host: String,
    port: u16,
    pub(crate) database: String,
    user: String,
    tls: bool,
    #[serde(default)]
    pub(crate) policy: crate::policy::Policy,
}

impl ConnectionTarget {
    pub(crate) fn same_endpoint(&self, other: &Self) -> bool {
        self.host == other.host
            && self.port == other.port
            && self.database == other.database
            && self.user == other.user
            && self.tls == other.tls
    }

    pub(crate) fn same_connection(&self, other: &Self) -> bool {
        self.host.to_lowercase() == other.host.to_lowercase()
            && self.port == other.port
            && self.database == other.database
            && self.user == other.user
            && self.tls == other.tls
    }

    pub(crate) fn normalize(&mut self) -> Result<(), String> {
        self.policy.validate()?;
        self.host = self.host.trim().to_owned();
        if self.host.is_empty()
            || self.database.is_empty()
            || self.user.is_empty()
            || self.port == 0
        {
            return Err(tr(
                "Enter a valid host, port, database, and username.",
                "Informe servidor, porta, banco e usuário válidos.",
            )
            .into());
        }
        Ok(())
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatementResult {
    columns: Option<Vec<String>>,
    rows: Vec<Vec<Option<String>>>,
    row_count: u64,
    truncated: bool,
    csv_error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExplainMode {
    Explain,
    Analyze,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TransactionState {
    Idle,
    Open,
    Aborted,
    #[default]
    Unknown,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransactionAction {
    Commit,
    Rollback,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionResult {
    transaction: TransactionState,
    error: Option<String>,
    history_error: Option<String>,
}

#[derive(Default)]
struct ExecutionOutput {
    statements: Vec<StatementResult>,
    csv: Vec<Option<Arc<CsvResult>>>,
    plan: Option<serde_json::Value>,
    error: Option<tokio_postgres::Error>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    history_recorded: bool,
    progress: ReadProgress,
    error_position: Option<u32>,
    statements: Vec<StatementResult>,
    csv_id: Option<Uuid>,
    #[serde(skip)]
    csv: Vec<Option<Arc<CsvResult>>>,
    plan: Option<serde_json::Value>,
    elapsed_ms: u64,
    error: Option<String>,
    cancelled: bool,
    transaction: TransactionState,
    history_error: Option<String>,
    execution_id: Option<Uuid>,
    edit_target: Option<QueryEditTarget>,
}

// The simple-query stream preserves text and CSV output, but drops column origins.
// Only inspect standalone SELECTs with direct projections and one source.
static EDITABLE_SELECT: LazyLock<Regex> = LazyLock::new(|| {
    let name = r#"(?:[a-z_][a-z_0-9$]*|\"(?:[^\"]|\"\")+\")"#;
    let field = format!(r"(?:{name}\s*\.\s*)?{name}");
    let item = format!(r"{field}(?:\s+as\s+{name})?");
    let literal = r"(?:'(?:[^'\\]|'')*'|[-+]?\d+(?:\.\d+)?|true|false|null)";
    let predicate = format!(
        r"{field}(?:\s+is\s+(?:not\s+)?null|\s*(?:<>|!=|<=|>=|=|<|>)\s*{literal}|\s+(?:i?like)\s+{literal})"
    );
    let order = format!(r"{field}(?:\s+(?:asc|desc))?(?:\s+nulls\s+(?:first|last))?");
    Regex::new(&format!(
        r"(?ix)\A\s*(?:--[^\r\n]*(?:\r?\n|\z)\s*)*select\s+
        (?:(?:{name}\s*\.\s*)?\*|{item}(?:\s*,\s*{item})*)\s+from\s+
        (?P<relation>(?:{name}\s*\.\s*)?{name})(?:\s+(?:as\s+)?{name})?
        (?:\s+where\s+{predicate}(?:\s+(?:and|or)\s+{predicate})*)?
        (?:\s+order\s+by\s+{order}(?:\s*,\s*{order})*)?
        (?:\s+limit\s+[0-9]+)?(?:\s+offset\s+[0-9]+)?\s*;?\s*\z"
    ))
    .expect("editable SELECT pattern")
});

#[derive(PartialEq, Eq)]
struct QueryOrigin {
    oid: u32,
    value_context: Vec<String>,
    columns: Vec<(i16, String, Type)>,
}

fn can_roundtrip_query_key(mut data_type: &Type) -> bool {
    while let Kind::Domain(base) = data_type.kind() {
        data_type = base;
    }
    // The original key comes from the text result, so avoid types with lossy output.
    [
        Type::BOOL,
        Type::BYTEA,
        Type::INT2,
        Type::INT4,
        Type::INT8,
        Type::TEXT,
        Type::VARCHAR,
        Type::BPCHAR,
        Type::NUMERIC,
        Type::UUID,
        Type::DATE,
    ]
    .contains(data_type)
}

async fn describe_query_origin(client: &Client, sql: &str, relation: &str) -> Option<QueryOrigin> {
    tokio::time::timeout(Duration::from_secs(1), async {
        let source = client
            .query_one(
                &format!("SELECT {VALUE_CONTEXT_SQL}, pg_catalog.to_regclass($1)::oid"),
                &[&relation],
            )
            .await
            .ok()?;
        let oid = source.get::<_, Option<u32>>(1)?;
        let statement = client.prepare(sql).await.ok()?;
        let mut columns = Vec::new();
        for column in statement.columns() {
            let number = column.column_id()?;
            if number <= 0
                || column.table_oid() != Some(oid)
                || columns.iter().any(|(existing, _, _)| *existing == number)
            {
                return None;
            }
            columns.push((number, column.name().into(), column.type_().clone()));
        }
        Some(QueryOrigin {
            oid,
            value_context: source.get(0),
            columns,
        })
    })
    .await
    .ok()
    .flatten()
}

pub(crate) fn postgres_error(error: tokio_postgres::Error) -> String {
    if let Some(db) = error.as_db_error() {
        let mut message = format!("{} [{}]", db.message(), db.code().code());
        if let Some(detail) = db.detail() {
            message.push_str(&format!("\n{}: {detail}", tr("Detail", "Detalhe")));
        }
        if let Some(hint) = db.hint() {
            message.push_str(&format!("\n{}: {hint}", tr("Hint", "Dica")));
        }
        return message;
    }

    match error.source() {
        Some(source) => format!("{error}: {source}"),
        None => error.to_string(),
    }
}

#[tauri::command]
pub async fn connect(
    tab_id: u32,
    options: ConnectionOptions,
    session: State<'_, Session>,
) -> Result<ConnectionInfo, String> {
    connect_with_options(tab_id, options, None, &session).await
}

#[tauri::command]
pub async fn connect_query_tab(
    tab_id: u32,
    source_tab_id: u32,
    source_connection_id: Uuid,
    session: State<'_, Session>,
) -> Result<ConnectionInfo, String> {
    if tab_id == source_tab_id {
        return Err(tr(
            "Select another tab to open the query.",
            "Selecione outra aba para abrir a consulta.",
        )
        .into());
    }
    let (info, catalog) = {
        let tabs = session.0.lock().await;
        match tabs.get(&source_tab_id) {
            Some(TabConnection::Connected(tab)) if tab.info.id == source_connection_id => {
                (tab.info.clone(), Arc::clone(&tab.catalog))
            }
            _ => {
                return Err(tr(
                    "The selected connection was closed.",
                    "A conexão selecionada foi encerrada.",
                )
                .into())
            }
        }
    };
    let permit = catalog
        .slots
        .clone()
        .map(|slots| {
            slots.try_acquire_owned().map_err(|_| {
                tr(
                    "Query session limit reached. Close an unused tab.",
                    "Limite de sessões de consulta atingido. Feche uma aba sem uso.",
                )
                .to_owned()
            })
        })
        .transpose()?;
    open_tab(
        tab_id,
        permit,
        true,
        info.target,
        info.profile_id.zip(info.profile_name),
        catalog,
        &session,
    )
    .await
}

pub(crate) async fn connect_with_options(
    tab_id: u32,
    options: ConnectionOptions,
    profile: Option<(Uuid, String)>,
    session: &Session,
) -> Result<ConnectionInfo, String> {
    let (target, config) = options.into_config()?;
    let catalog = Arc::new(crate::catalog::CatalogConnection::new(
        config,
        &target.policy,
    ));
    open_tab(tab_id, None, false, target, profile, catalog, session).await
}

pub(crate) async fn check_connection(options: ConnectionOptions) -> Result<(), String> {
    let (_, config) = options.into_config()?;
    open_client(&config).await.map(drop)
}

async fn open_tab(
    tab_id: u32,
    permit: Option<tokio::sync::OwnedSemaphorePermit>,
    is_editor: bool,
    target: ConnectionTarget,
    profile: Option<(Uuid, String)>,
    catalog: Arc<crate::catalog::CatalogConnection>,
    session: &Session,
) -> Result<ConnectionInfo, String> {
    let previous = {
        let mut tabs = session.0.lock().await;
        if tabs.get(&tab_id).is_some_and(TabConnection::busy) {
            return Err(tr(
                "This tab's session is busy.",
                "A sessão desta aba está ocupada.",
            )
            .into());
        }
        tabs.insert(tab_id, TabConnection::Connecting)
    };
    let opening = async {
        let client = catalog.open_editor().await?;
        let pid = tokio::time::timeout(
            Duration::from_secs(10),
            client.query_one("SELECT pg_backend_pid(), current_setting('server_version'), current_schema()::text, current_setting('client_encoding')", &[]),
        )
        .await
        .map_err(|_| {
            tr(
                "The server did not respond within 10 seconds.",
                "O servidor não respondeu em 10 segundos.",
            )
            .to_owned()
        })?
        .map_err(postgres_error)?;
        Ok::<_, String>((client, pid))
    }
    .await;
    let mut tabs = session.0.lock().await;
    let (editor, metadata) = match opening {
        Ok(editor) => editor,
        Err(error) => {
            if let Some(previous) = previous {
                tabs.insert(tab_id, previous);
            } else {
                tabs.remove(&tab_id);
            }
            return Err(error);
        }
    };
    let (profile_id, profile_name) =
        profile.map_or((None, None), |(id, name)| (Some(id), Some(name)));
    let backend_pid = metadata.get(0);
    let info = ConnectionInfo {
        version: metadata.get(1),
        schema: metadata.get(2),
        encoding: metadata.get(3),
        id: Uuid::new_v4(),
        target,
        profile_name,
        profile_id,
    };
    tabs.insert(
        tab_id,
        TabConnection::Connected(EditorTab {
            info: info.clone(),
            client: is_editor.then(|| Arc::new(editor)),
            reusable: true,
            last_used: Instant::now(),
            backend_pid,
            catalog,
            active: None,
            csv: None,
            _permit: permit,
        }),
    );
    Ok(info)
}

#[tauri::command]
pub async fn has_open_transactions(
    catalog_tab_id: u32,
    tab_ids: Vec<u32>,
    session: State<'_, Session>,
) -> Result<bool, String> {
    let (catalog, pids) = {
        let tabs = session.0.lock().await;
        let Some(TabConnection::Connected(source)) = tabs.get(&catalog_tab_id) else {
            return Ok(false);
        };
        let pids: Vec<_> = tab_ids
            .iter()
            .filter_map(|id| match tabs.get(id) {
                Some(TabConnection::Connected(tab))
                    if Arc::ptr_eq(&tab.catalog, &source.catalog) =>
                {
                    Some(tab.backend_pid)
                }
                _ => None,
            })
            .collect();
        (Arc::clone(&source.catalog), pids)
    };
    catalog.has_open_transactions(&pids).await
}

struct PostgresTlsConnector;

impl MakeTlsConnect<Socket> for PostgresTlsConnector {
    type Stream = <MakeTlsConnector as MakeTlsConnect<Socket>>::Stream;
    type TlsConnect = <MakeTlsConnector as MakeTlsConnect<Socket>>::TlsConnect;
    type Error = native_tls::Error;

    fn make_tls_connect(&mut self, domain: &str) -> Result<Self::TlsConnect, Self::Error> {
        let mut builder = native_tls::TlsConnector::builder();
        if is_amazon_rds_domain(domain) {
            // Root CAs from the AWS commercial-region bundle:
            // https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
            for root in
                native_tls::Certificate::stack_from_pem(include_bytes!("amazon-rds-roots.pem"))?
            {
                builder.add_root_certificate(root);
            }
        }
        let mut connector = MakeTlsConnector::new(builder.build()?);
        MakeTlsConnect::<Socket>::make_tls_connect(&mut connector, domain)
    }
}

fn is_amazon_rds_domain(domain: &str) -> bool {
    domain
        .trim_end_matches('.')
        .to_ascii_lowercase()
        .ends_with(".rds.amazonaws.com")
}

pub(crate) async fn open_client(config: &Config) -> Result<Client, String> {
    let (client, connection) = tokio::time::timeout(
        Duration::from_secs(10),
        config.connect(PostgresTlsConnector),
    )
    .await
    .map_err(|_| {
        tr(
            "The server did not respond within 10 seconds.",
            "O servidor não respondeu em 10 segundos.",
        )
    })?
    .map_err(postgres_error)?;

    tauri::async_runtime::spawn(async move {
        if let Err(error) = connection.await {
            eprintln!("PostgreSQL session closed: {error}");
        }
    });
    Ok(client)
}

#[tauri::command]
pub async fn close_sessions(tab_ids: Vec<u32>, session: State<'_, Session>) -> Result<(), String> {
    let mut tabs = session.0.lock().await;
    if tab_ids
        .iter()
        .any(|id| tabs.get(id).is_some_and(TabConnection::busy))
    {
        return Err(tr("A session is busy.", "Há uma sessão ocupada.").into());
    }
    for tab_id in tab_ids {
        tabs.remove(&tab_id);
    }
    Ok(())
}

#[tauri::command]
pub async fn inspect_sql(
    tab_id: u32,
    connection_id: Uuid,
    sql: String,
    session: State<'_, Session>,
) -> Result<Vec<String>, String> {
    let catalog = session
        .catalog(tab_id, connection_id)
        .await
        .ok_or(tr("Disconnected", "Desconectado"))?;
    catalog.policy.inspect(&sql)
}

static STATELESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:SELECT\s+(?:[0-9]+|NULL|TRUE|FALSE|current_user|current_database\(\))|SHOW\s+[a-z_]+)\s*;?\s*$").unwrap()
});
static RESET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\s*DISCARD\s+ALL\s*;?\s*$").unwrap());

#[tauri::command]
pub async fn release_idle(
    tab_ids: Vec<u32>,
    session: State<'_, Session>,
) -> Result<Vec<u32>, String> {
    let mut tabs = session.0.lock().await;
    let mut released = vec![];
    for id in tab_ids {
        if let Some(TabConnection::Connected(tab)) = tabs.get_mut(&id) {
            let minutes = tab.catalog.policy.idle_minutes;
            if minutes > 0
                && tab.active.is_none()
                && tab.reusable
                && tab.client.is_some()
                && tab.last_used.elapsed() >= Duration::from_secs(u64::from(minutes) * 60)
            {
                tab.client = None;
                tab._permit = None;
                released.push(id);
            }
        }
    }
    Ok(released)
}

#[tauri::command]
pub async fn connection_lost(
    tab_id: u32,
    connection_id: Uuid,
    session: State<'_, Session>,
) -> Result<bool, String> {
    let tabs = session.0.lock().await;
    Ok(
        matches!(tabs.get(&tab_id),Some(TabConnection::Connected(tab)) if tab.info.id==connection_id && tab.client.as_ref().is_some_and(|c|c.is_closed())),
    )
}

#[tauri::command]
pub async fn session_status(
    tab_id: u32,
    connection_id: Uuid,
    session: State<'_, Session>,
) -> Result<TransactionState, String> {
    let (catalog, pid) = {
        let tabs = session.0.lock().await;
        match tabs.get(&tab_id) {
            Some(TabConnection::Connected(tab))
                if tab.info.id == connection_id
                    && tab.active.is_none()
                    && tab.client.as_ref().is_some_and(|c| !c.is_closed()) =>
            {
                (tab.catalog.clone(), tab.backend_pid)
            }
            Some(TabConnection::Connected(tab))
                if tab.info.id == connection_id && tab.client.is_none() =>
            {
                return Ok(TransactionState::Idle)
            }
            Some(tab) if tab.busy() => {
                return Err(tr("A session is busy.", "Há uma sessão ocupada.").into())
            }
            _ => return Ok(TransactionState::Unknown),
        }
    };
    Ok(catalog.transaction_state(pid).await)
}

#[tauri::command]
pub async fn execute_sql(
    app: AppHandle,
    tab_id: u32,
    connection_id: Uuid,
    sql: String,
    parameters: Option<Vec<Parameter>>,
    template: Option<String>,
    explain: Option<ExplainMode>,
    started: Channel<Uuid>,
    limits: Option<ReadLimits>,
    progress: Channel<ReadProgress>,
    confirmation: Option<String>,
    private_tab: Option<bool>,
    session: State<'_, Session>,
) -> Result<QueryResult, String> {
    if sql.trim().is_empty() {
        return Err(tr("Enter a SQL statement.", "Digite uma instrução SQL.").into());
    }

    let catalog = session
        .catalog(tab_id, connection_id)
        .await
        .ok_or(tr("Disconnected", "Desconectado"))?;
    let risks = catalog.policy.inspect(&sql)?;
    let limits = limits.unwrap_or_default();
    let preview = if explain.is_none() {
        limits.preview(&sql)?
    } else {
        None
    };
    let (cancel, mut cancellations) = mpsc::channel(1);
    let has_grid = explain.is_none();
    let id = Uuid::new_v4();
    let mode = match explain {
        None => HistoryMode::Query,
        Some(ExplainMode::Explain) => HistoryMode::Explain,
        Some(ExplainMode::Analyze) => HistoryMode::Analyze,
    };
    let (editor, catalog, pid, history_connection) = {
        let mut tabs = session.0.lock().await;
        let Some(TabConnection::Connected(tab)) = tabs.get_mut(&tab_id) else {
            return Err(tr(
                "Connect this tab to a database to run SQL.",
                "Conecte esta aba a um banco para executar SQL.",
            )
            .into());
        };
        if tab.info.id != connection_id {
            return Err(tr(
                "This tab's connection changed.",
                "A conexão desta aba mudou.",
            )
            .into());
        }
        if tab.active.is_some() {
            return Err(tr(
                "The query is still running.",
                "A consulta ainda está em execução.",
            )
            .into());
        }
        if !risks.is_empty() && confirmation.as_deref() != Some(&tab.info.target.database) {
            return Err(tr(
                "Confirm the destination database.",
                "Confirme o banco de destino.",
            )
            .into());
        }
        let client = tab
            .client
            .clone()
            .ok_or(tr("Disconnected", "Desconectado"))?;
        tab.active = Some(EditorActivity::Query(ActiveQuery { id, cancel }));
        if has_grid {
            tab.csv = None;
        }
        (
            client,
            Arc::clone(&tab.catalog),
            tab.backend_pid,
            tab.info.history_connection(),
        )
    };
    if let Err(error) = started.send(id) {
        if let Some(TabConnection::Connected(tab)) = session.0.lock().await.get_mut(&tab_id) {
            tab.active = None;
        }
        return Err(error.to_string());
    }
    let start = Instant::now();
    let candidate = (has_grid && preview.is_none() && !catalog.policy.read_only)
        .then(|| EDITABLE_SELECT.captures(&sql))
        .flatten()
        .and_then(|captures| captures.name("relation"))
        .map(|matched| matched.as_str());
    let origin = if let Some(relation) = candidate {
        if catalog.transaction_state(pid).await == TransactionState::Idle {
            describe_query_origin(&editor, &sql, relation)
                .await
                .map(|origin| (relation, origin))
        } else {
            None
        }
    } else {
        None
    };
    let mut outcome = match run_query(
        &editor,
        preview.as_deref().unwrap_or(&sql),
        parameters.as_deref().unwrap_or_default(),
        explain,
        &mut cancellations,
        &limits,
        Some(progress),
    )
    .await
    {
        Ok(result) => result,
        Err(error) => QueryResult {
            error: Some(error),
            elapsed_ms: start.elapsed().as_millis() as u64,
            ..QueryResult::default()
        },
    };
    drop(cancellations);
    outcome.execution_id = Some(id);
    if !editor.is_closed() {
        outcome.transaction = catalog.transaction_state(pid).await;
    }
    if let Some((relation, origin)) = origin {
        if !outcome.cancelled
            && outcome.error.is_none()
            && outcome.transaction == TransactionState::Idle
            && outcome.statements.len() == 1
            && !outcome.statements[0].rows.is_empty()
            && outcome.statements[0].columns.as_ref().is_some_and(|names| {
                names
                    .iter()
                    .map(String::as_str)
                    .eq(origin.columns.iter().map(|(_, name, _)| name.as_str()))
            })
            && describe_query_origin(&editor, &sql, relation)
                .await
                .as_ref()
                == Some(&origin)
        {
            let projection: Vec<_> = origin
                .columns
                .iter()
                .map(|(number, _, _)| *number)
                .collect();
            let key_columns: Vec<_> = origin
                .columns
                .iter()
                .filter_map(|(number, _, data_type)| {
                    can_roundtrip_query_key(data_type).then_some(*number)
                })
                .collect();
            outcome.edit_target = tokio::time::timeout(
                Duration::from_secs(2),
                query_edit_target(
                    &catalog,
                    origin.oid,
                    &projection,
                    &key_columns,
                    origin.value_context,
                ),
            )
            .await
            .ok()
            .flatten();
        }
    }
    if let Some(TabConnection::Connected(tab)) = session.0.lock().await.get_mut(&tab_id) {
        tab.active = None;
        tab.last_used = Instant::now();
        // Only release sessions whose entire history is known to be stateless.
        // A SELECT may call functions, take locks, or modify session settings.
        tab.reusable = outcome.error.is_none()
            && !outcome.cancelled
            && outcome.transaction == TransactionState::Idle
            && ((tab.reusable && STATELESS.is_match(&sql)) || (has_grid && RESET.is_match(&sql)));
        if outcome.csv.iter().any(Option::is_some) {
            tab.csv = Some(TabCsvResults {
                id,
                statements: std::mem::take(&mut outcome.csv),
            });
            outcome.csv_id = Some(id);
        }
    }
    let status = if outcome.cancelled {
        HistoryStatus::Cancelled
    } else if outcome.error.is_some() {
        HistoryStatus::Error
    } else {
        HistoryStatus::Success
    };
    if private_tab != Some(true) {
        let recorded = query_history::record(
            &app,
            history_connection,
            template.unwrap_or(sql),
            outcome.elapsed_ms,
            mode,
            status,
        )
        .await;
        outcome.history_recorded = matches!(recorded, Ok(true));
        outcome.history_error = recorded.err();
    }
    Ok(outcome)
}

#[cfg(test)]
pub(crate) fn qa_config() -> Config {
    let mut c = Config::new();
    c.host("127.0.0.1")
        .port(
            std::env::var("SACI_QA_PORT")
                .expect("Set SACI_QA_PORT for a disposable saci_qa database")
                .parse()
                .unwrap(),
        )
        .user("postgres")
        .dbname("saci_qa")
        .password(std::env::var("SACI_QA_PASSWORD").unwrap())
        .ssl_mode(SslMode::Disable);
    c
}

#[cfg(test)]
mod integration {
    use super::*;

    #[test]
    fn amazon_rds_tls_connector_loads_roots_only_for_aws_endpoints() {
        let domain = "database.id.us-east-1.RDS.AMAZONAWS.COM";
        assert!(is_amazon_rds_domain(domain));
        assert!(!is_amazon_rds_domain("rds.amazonaws.com.example.org"));
        assert!(!is_amazon_rds_domain("not-rds.amazonaws.com"));

        let roots = native_tls::Certificate::stack_from_pem(include_bytes!("amazon-rds-roots.pem"))
            .unwrap();
        assert!(!roots.is_empty());
        PostgresTlsConnector.make_tls_connect(domain).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn bound_parameters_keep_session_and_text_results() {
        let c = open_client(&qa_config()).await.unwrap();
        c.batch_execute("CREATE TEMP TABLE items(id bigint, label text)")
            .await
            .unwrap();
        let args: Vec<Parameter> = serde_json::from_str(
            r#"[
            {"kind":"auto","value":"1024"}, {"kind":"text","value":"'); DROP TABLE items; --"},
            {"kind":"number","value":"12.30"}, {"kind":"date","value":"2026-12-01"},
            {"kind":"boolean","value":"true"}, {"kind":"text","value":null}
        ]"#,
        )
        .unwrap();
        let limits = ReadLimits::default();
        let mut stats = ReadProgress::default();
        let inserted = read_statements(
            &c,
            "INSERT INTO items VALUES ($1,$2)",
            &args[..2],
            &limits,
            &mut stats,
            None,
        )
        .await
        .unwrap();
        assert!(inserted.error.is_none(), "{:?}", inserted.error);
        assert_eq!(inserted.statements[0].row_count, 1);
        let sql = "SELECT id, label, $3, $4, $5, $6, $3 FROM items WHERE id=$1 AND label=$2;";
        let result = read_statements(&c, sql, &args, &limits, &mut stats, None)
            .await
            .unwrap();
        assert!(result.error.is_none(), "{:?}", result.error);
        assert!(result.csv[0].is_some());
        assert_eq!(
            result.statements[0].rows[0],
            [
                Some("1024"),
                Some("'); DROP TABLE items; --"),
                Some("12.30"),
                Some("2026-12-01"),
                Some("true"),
                None,
                Some("12.30")
            ]
            .map(|v| v.map(str::to_owned))
        );
        assert!(read_plan(&c, sql, &args, ExplainMode::Explain)
            .await
            .unwrap()
            .plan
            .is_some());
        let updated = read_statements(
            &c,
            "UPDATE items SET label=$2 WHERE id=$1 RETURNING id",
            &args[..2],
            &limits,
            &mut stats,
            None,
        )
        .await
        .unwrap();
        assert_eq!(updated.statements[0].rows[0][0].as_deref(), Some("1024"));
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn diagnostic_position_matches_selected_sql_and_plan() {
        let c = open_client(&qa_config()).await.unwrap();
        let sql = "SELECT '💡', missing_cycle_column";
        let (_sender, mut receiver) = mpsc::channel(1);
        for mode in [None, Some(ExplainMode::Explain), Some(ExplainMode::Analyze)] {
            let result = run_query(
                &c,
                sql,
                &[],
                mode,
                &mut receiver,
                &ReadLimits::default(),
                None,
            )
            .await
            .unwrap();
            assert!(result.error.unwrap().contains("42703"));
            assert_eq!(result.error_position, Some(13));
        }
    }
    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn isolated_transactions_cancel_and_reconnect() {
        let config = qa_config();
        let a = open_client(&config).await.unwrap();
        let b = open_client(&config).await.unwrap();
        let catalog = crate::catalog::CatalogConnection::new(config.clone(), &Default::default());
        let pid: i32 = a
            .query_one("select pg_backend_pid()", &[])
            .await
            .unwrap()
            .get(0);
        let (left, right) = tokio::join!(
            a.batch_execute("BEGIN; CREATE TEMP TABLE isolated(id int); SELECT pg_sleep(0.05)"),
            b.query_one("select to_regclass('pg_temp.isolated') is null", &[])
        );
        left.unwrap();
        assert!(right.unwrap().get::<_, bool>(0));
        assert!(catalog.transaction_state(pid).await == TransactionState::Open);
        let (sender, mut rx) = mpsc::channel(1);
        let cancel = async {
            for _ in 0..100 {
                if b.query_one("select exists(select 1 from pg_stat_activity where pid=$1 and state='active' and query='select pg_sleep(5)')",&[&pid]).await.unwrap().get::<_,bool>(0){break}
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let (tx, answer) = oneshot::channel::<Result<bool, String>>();
            sender.send(tx).await.unwrap();
            assert!(answer.await.unwrap().unwrap());
        };
        let limits = ReadLimits::default();
        let (result, _) = tokio::join!(
            run_query(&a, "select pg_sleep(5)", &[], None, &mut rx, &limits, None),
            cancel
        );
        assert!(result.unwrap().cancelled);
        assert!(catalog.transaction_state(pid).await == TransactionState::Aborted);
        a.batch_execute("ROLLBACK").await.unwrap();
        assert!(catalog.transaction_state(pid).await == TransactionState::Idle);
        b.query_one("SELECT pg_terminate_backend($1)", &[&pid])
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while !a.is_closed() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(a.simple_query("select 1").await.is_err());
        open_client(&config)
            .await
            .unwrap()
            .simple_query("select 1")
            .await
            .unwrap();
    }
    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn complete_export_with_limited_preview() {
        let c = open_client(&qa_config()).await.unwrap();
        c.batch_execute("create temp table bench as select i, null::text as n, '' as empty, repeat('á',120) as txt, jsonb_build_object('id',i) as j from generate_series(1,2000) i").await.unwrap();
        let sql = "select * from bench order by i;";
        let limits = ReadLimits {
            quick: true,
            ..Default::default()
        };
        assert!(limits
            .preview("select * from bench; delete from bench")
            .is_err());
        let mut stats = ReadProgress::default();
        let start = Instant::now();
        let quick = read_statements(
            &c,
            &limits.preview(sql).unwrap().unwrap(),
            &[],
            &limits,
            &mut stats,
            None,
        )
        .await
        .unwrap();
        println!("quick {:?} {:?}", start.elapsed(), stats);
        assert_eq!(stats.rows, 500);
        let mut stats = ReadProgress::default();
        let start = Instant::now();
        let output = read_statements(&c, sql, &[], &ReadLimits::default(), &mut stats, None)
            .await
            .unwrap();
        println!("full {:?} {:?}", start.elapsed(), stats);
        assert_eq!(quick.statements[0].rows, output.statements[0].rows);
        assert_eq!(output.statements[0].rows.len(), MAX_ROWS);
        assert!(output.statements[0].truncated);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("out.csv");
        output.csv[0]
            .as_ref()
            .unwrap()
            .write_to(&path, crate::csv_export::Format::Csv)
            .unwrap();
        let json = dir.path().join("out.json");
        output.csv[0]
            .as_ref()
            .unwrap()
            .write_to(&json, crate::csv_export::Format::Json)
            .unwrap();
        let rows: serde_json::Value =
            serde_json::from_reader(std::fs::File::open(json).unwrap()).unwrap();
        assert_eq!(rows[1999]["i"], "2000");
        assert_eq!(rows[0]["empty"], "");
        assert!(rows[0]["n"].is_null());
        use calamine::Reader;
        let xlsx = dir.path().join("out.xlsx");
        output.csv[0]
            .as_ref()
            .unwrap()
            .write_to(&xlsx, crate::csv_export::Format::Xlsx)
            .unwrap();
        let mut book: calamine::Xlsx<_> = calamine::open_workbook(xlsx).unwrap();
        assert_eq!(book.worksheet_range_at(0).unwrap().unwrap().height(), 2001);
        let csv = std::fs::read_to_string(path).unwrap();
        assert_eq!(csv.lines().count(), 2001);
        assert!(csv.lines().last().unwrap().starts_with("2000,,\"\""));
    }
}

#[cfg(test)]
mod query_edit_tests {
    use super::{can_roundtrip_query_key, EDITABLE_SELECT};
    use tokio_postgres::types::Type;

    #[test]
    fn restricts_editing_to_standalone_single_table_selects() {
        for sql in [
            "select * from vendas.pedidos;",
            "-- pedidos\nSELECT p.id, p.total AS valor FROM vendas.pedidos p WHERE p.status = 'pago; hoje' ORDER BY p.id DESC LIMIT 10 OFFSET 1;",
            "SELECT \"Chave\", \"Preço\" FROM \"Minha Loja\".\"Pedidos\"",
        ] {
            assert!(EDITABLE_SELECT.is_match(sql), "{sql}");
        }
        for sql in [
            "SELECT * FROM a; SELECT * FROM b;",
            "SELECT a.id FROM a JOIN a b ON a.id = b.id",
            "SELECT * FROM a, b",
            "SELECT DISTINCT id FROM a",
            "SELECT id, count(*) FROM a GROUP BY id",
            "SELECT id, total * 2 AS total FROM a",
            "SELECT id FROM a UNION ALL SELECT id FROM b",
            "SELECT * FROM a FOR UPDATE",
            "WITH a AS (SELECT * FROM b) SELECT * FROM a",
        ] {
            assert!(!EDITABLE_SELECT.is_match(sql), "{sql}");
        }
    }

    #[test]
    fn query_keys_require_lossless_text_output() {
        assert!(can_roundtrip_query_key(&Type::INT4));
        assert!(can_roundtrip_query_key(&Type::UUID));
        assert!(!can_roundtrip_query_key(&Type::FLOAT8));
    }
}

#[tauri::command]
pub async fn complete_transaction(
    app: AppHandle,
    tab_id: u32,
    connection_id: Uuid,
    action: TransactionAction,
    private_tab: Option<bool>,
    session: State<'_, Session>,
) -> Result<TransactionResult, String> {
    let (editor, catalog, pid, history_connection) = {
        let mut tabs = session.0.lock().await;
        let Some(TabConnection::Connected(tab)) = tabs.get_mut(&tab_id) else {
            return Err(tr(
                "This tab's session was closed.",
                "A sessão desta aba foi encerrada.",
            )
            .into());
        };
        if tab.info.id != connection_id {
            return Err(tr(
                "This tab's connection changed.",
                "A conexão desta aba mudou.",
            )
            .into());
        }
        if tab.active.is_some() {
            return Err(tr(
                "This tab's session is busy.",
                "A sessão desta aba está ocupada.",
            )
            .into());
        }
        let client = tab
            .client
            .clone()
            .ok_or(tr("Disconnected", "Desconectado"))?;
        tab.active = Some(EditorActivity::Transaction);
        (
            client,
            Arc::clone(&tab.catalog),
            tab.backend_pid,
            tab.info.history_connection(),
        )
    };
    let mut transaction = catalog.transaction_state(pid).await;
    let mut history_error = None;
    let error = match (action, transaction) {
        (_, TransactionState::Idle) => Some(
            tr(
                "This tab has no open transaction.",
                "Esta aba não tem uma transação aberta.",
            )
            .into(),
        ),
        (_, TransactionState::Unknown) => Some(
            tr(
                "Could not confirm this tab's transaction status.",
                "Não foi possível confirmar o estado da transação desta aba.",
            )
            .into(),
        ),
        (TransactionAction::Commit, TransactionState::Aborted) => Some(
            tr(
                "The transaction was aborted. Use Rollback in this tab.",
                "A transação foi abortada. Use Rollback nesta aba.",
            )
            .into(),
        ),
        _ => {
            let (sql, mode) = match action {
                TransactionAction::Commit => ("COMMIT", HistoryMode::Commit),
                TransactionAction::Rollback => ("ROLLBACK", HistoryMode::Rollback),
            };
            let start = Instant::now();
            let error = editor.simple_query(sql).await.err().map(postgres_error);
            let elapsed = start.elapsed().as_millis() as u64;
            transaction = if editor.is_closed() {
                TransactionState::Unknown
            } else {
                catalog.transaction_state(pid).await
            };
            let status = if error.is_some() {
                HistoryStatus::Error
            } else {
                HistoryStatus::Success
            };
            if private_tab != Some(true) {
                history_error = query_history::record(
                    &app,
                    history_connection,
                    sql.into(),
                    elapsed,
                    mode,
                    status,
                )
                .await
                .err();
            }
            error
        }
    };
    if let Some(TabConnection::Connected(tab)) = session.0.lock().await.get_mut(&tab_id) {
        tab.active = None;
    }
    Ok(TransactionResult {
        transaction,
        error,
        history_error,
    })
}

#[tauri::command]
pub async fn cancel_query(
    tab_id: u32,
    execution_id: Uuid,
    session: State<'_, Session>,
) -> Result<bool, String> {
    let (reply, result) = oneshot::channel();
    {
        let tabs = session.0.lock().await;
        let Some(TabConnection::Connected(tab)) = tabs.get(&tab_id) else {
            return Ok(false);
        };
        let Some(EditorActivity::Query(active)) = tab.active.as_ref() else {
            return Ok(false);
        };
        if active.id != execution_id {
            return Ok(false);
        }
        match active.cancel.try_send(reply) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Closed(_)) => return Ok(false),
            Err(mpsc::error::TrySendError::Full(_)) => {
                return Err(tr(
                    "A cancellation request is already in progress.",
                    "Já há um pedido de cancelamento em andamento.",
                )
                .into())
            }
        }
    }
    result.await.unwrap_or(Ok(false))
}

pub(crate) async fn send_cancel(token: &CancelToken) -> Result<bool, String> {
    tokio::time::timeout(
        Duration::from_secs(5),
        token.cancel_query(PostgresTlsConnector),
    )
    .await
    .map_err(|_| {
        tr(
            "The cancellation request was not sent within 5 seconds.",
            "O pedido de cancelamento não foi enviado em 5 segundos.",
        )
        .to_owned()
    })?
    .map(|()| true)
    .map_err(postgres_error)
}

#[derive(Deserialize)]
pub struct ReadLimits {
    rows: usize,
    mib: usize,
    quick: bool,
}
impl Default for ReadLimits {
    fn default() -> Self {
        Self {
            rows: MAX_ROWS,
            mib: MAX_RESULT_BYTES >> 20,
            quick: false,
        }
    }
}
const PREVIEW_PREFIX: &str = "SELECT * FROM (\n";
impl ReadLimits {
    fn preview(&self, sql: &str) -> Result<Option<String>, String> {
        if !(1..=5000).contains(&self.rows) || !(1..=16).contains(&self.mib) {
            return Err(tr("Invalid grid limits.", "Limites de grade inválidos.").into());
        }
        if !self.quick {
            return Ok(None);
        }
        use sqlparser::{ast::Statement, dialect::PostgreSqlDialect, parser::Parser};
        if !EDITABLE_SELECT.is_match(sql) || !Parser::parse_sql(&PostgreSqlDialect{},sql).is_ok_and(|v|matches!(&v[..],[Statement::Query(q)] if q.locks.is_empty() && q.body.as_select().is_some_and(|s|s.into.is_none()))){
            return Err(tr("Quick preview requires a single simple SELECT from a table. Switch to full mode for other SQL.","A prévia rápida exige um SELECT simples de uma tabela. Use o modo completo para outros comandos.").into())
        }
        Ok(Some(format!(
            "{PREVIEW_PREFIX}{}\n) AS saci_preview LIMIT {}",
            sql.trim_end().trim_end_matches(';'),
            self.rows
        )))
    }
}
#[derive(Default, Serialize, Debug, Copy, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReadProgress {
    rows: u64,
    wire: u64,
    grid: usize,
    disk: usize,
    quick: bool,
}

async fn run_query(
    client: &Client,
    sql: &str,
    parameters: &[Parameter],
    explain: Option<ExplainMode>,
    cancellations: &mut mpsc::Receiver<CancelReply>,
    limits: &ReadLimits,
    channel: Option<Channel<ReadProgress>>,
) -> Result<QueryResult, String> {
    if let Ok(reply) = cancellations.try_recv() {
        let _ = reply.send(Ok(true));
        return Ok(QueryResult {
            cancelled: true,
            ..QueryResult::default()
        });
    }
    let start = Instant::now();
    let prefix = explain.as_ref().map_or(
        if limits.quick {
            PREVIEW_PREFIX.len() as u32
        } else {
            0
        },
        |mode| plan_prefix(mode).len() as u32,
    );
    let mut progress = ReadProgress::default();
    let mut cancel_sent = false;
    let output = {
        let results = async {
            match explain {
                Some(mode) => read_plan(client, sql, parameters, mode).await,
                None => {
                    read_statements(client, sql, parameters, limits, &mut progress, channel).await
                }
            }
        };
        pin_mut!(results);

        loop {
            tokio::select! {
                biased;
                result = &mut results => break result?,
                Some(reply) = cancellations.recv() => {
                    let result = if cancel_sent { Ok(true) } else { send_cancel(&client.cancel_token()).await };
                    cancel_sent = matches!(result, Ok(true));
                    let _ = reply.send(result);
                }
            }
        }
    };
    let ExecutionOutput {
        statements,
        csv,
        plan,
        error,
    } = output;
    let cancelled = cancel_sent
        && error.as_ref().and_then(tokio_postgres::Error::code) == Some(&SqlState::QUERY_CANCELED);
    let error_position =
        error
            .as_ref()
            .and_then(|e| e.as_db_error())
            .and_then(|db| match db.position()? {
                tokio_postgres::error::ErrorPosition::Original(pos) => {
                    pos.checked_sub(prefix).filter(|p| *p > 0)
                }
                _ => None,
            });
    Ok(QueryResult {
        progress,
        error_position,
        statements,
        csv,
        plan,
        elapsed_ms: start.elapsed().as_millis() as u64,
        error: if cancelled {
            None
        } else {
            error.map(postgres_error)
        },
        cancelled,
        ..QueryResult::default()
    })
}

fn plan_prefix(mode: &ExplainMode) -> &'static str {
    match mode {
        ExplainMode::Explain => "EXPLAIN (FORMAT JSON)\n",
        ExplainMode::Analyze => "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)\n",
    }
}

async fn read_plan(
    client: &Client,
    sql: &str,
    parameters: &[Parameter],
    mode: ExplainMode,
) -> Result<ExecutionOutput, String> {
    let statement = format!("{}{sql}", plan_prefix(&mode));
    // The extended protocol rejects multiple statements before executing any of them.
    let args: Vec<_> = parameters
        .iter()
        .map(|p| (p as &(dyn tokio_postgres::types::ToSql + Sync), p.ty()))
        .collect();
    match client.query_typed_one(&statement, &args).await {
        Ok(row) => Ok(ExecutionOutput {
            plan: Some(row.try_get(0).map_err(postgres_error)?),
            ..ExecutionOutput::default()
        }),
        Err(error) => Ok(ExecutionOutput {
            error: Some(error),
            ..ExecutionOutput::default()
        }),
    }
}

enum QueryEvent {
    Columns(Vec<String>),
    Simple(tokio_postgres::SimpleQueryRow),
    Bound(tokio_postgres::Row),
    Complete(u64),
}

enum QueryRows {
    Simple(std::pin::Pin<Box<tokio_postgres::SimpleQueryStream>>),
    Bound(
        Option<Vec<String>>,
        std::pin::Pin<Box<tokio_postgres::RowStream>>,
        bool,
    ),
}

impl QueryRows {
    async fn next(&mut self) -> Result<Option<QueryEvent>, tokio_postgres::Error> {
        match self {
            Self::Simple(stream) => loop {
                return Ok(match stream.try_next().await? {
                    Some(SimpleQueryMessage::RowDescription(cols)) => Some(QueryEvent::Columns(
                        cols.iter().map(|c| c.name().to_owned()).collect(),
                    )),
                    Some(SimpleQueryMessage::Row(row)) => Some(QueryEvent::Simple(row)),
                    Some(SimpleQueryMessage::CommandComplete(count)) => {
                        Some(QueryEvent::Complete(count))
                    }
                    Some(_) => continue,
                    None => None,
                });
            },
            Self::Bound(names, stream, done) => {
                if *done {
                    return Ok(None);
                }
                if let Some(cols) = names.take() {
                    return Ok(Some(QueryEvent::Columns(cols)));
                }
                Ok(Some(match stream.try_next().await? {
                    Some(row) => QueryEvent::Bound(row),
                    None => {
                        *done = true;
                        QueryEvent::Complete(stream.rows_affected().unwrap_or(0))
                    }
                }))
            }
        }
    }
}

async fn read_statements(
    client: &Client,
    sql: &str,
    parameters: &[Parameter],
    limits: &ReadLimits,
    progress: &mut ReadProgress,
    channel: Option<Channel<ReadProgress>>,
) -> Result<ExecutionOutput, String> {
    let stream = if parameters.is_empty() {
        client
            .simple_query_raw(sql)
            .await
            .map(|s| QueryRows::Simple(Box::pin(s)))
    } else {
        parameters::query(client, sql, parameters)
            .await
            .map(|(names, s)| {
                QueryRows::Bound((!names.is_empty()).then_some(names), Box::pin(s), false)
            })
    };
    let mut stream = match stream {
        Ok(stream) => stream,
        Err(error) => {
            return Ok(ExecutionOutput {
                error: Some(error),
                ..Default::default()
            })
        }
    };
    let mut statements = Vec::new();
    let mut csv_results = Vec::new();
    let mut csv = None;
    let mut result = StatementResult::default();
    let mut remaining_bytes = limits.mib << 20;
    progress.quick = limits.quick;
    let mut last = Instant::now();
    let mut previous_disk = 0;
    let error = loop {
        match stream.next().await {
            Ok(Some(QueryEvent::Columns(columns))) => {
                let mut builder = CsvBuilder::new();
                match builder
                    .append(columns.iter().map(|column| Some(column.as_str())))
                    .await
                {
                    Ok(()) => csv = Some(builder),
                    Err(error) => result.csv_error = Some(error.to_string()),
                }
                result.columns = Some(columns);
            }
            Ok(Some(event @ (QueryEvent::Simple(_) | QueryEvent::Bound(_)))) => {
                let show_row = !result.truncated && result.rows.len() < limits.rows;
                if !show_row {
                    result.truncated = true;
                }
                let cells: Vec<_> = (0..result.columns.as_ref().map_or(0, Vec::len))
                    .map(|index| match &event {
                        QueryEvent::Simple(row) => row.try_get(index),
                        QueryEvent::Bound(row) => row.try_get(index),
                        _ => unreachable!(),
                    })
                    .collect::<Result<_, _>>()
                    .map_err(postgres_error)?;
                if let Some(builder) = &mut csv {
                    if let Err(error) = builder.append(cells.iter().copied()).await {
                        csv = None;
                        result.csv_error = Some(error.to_string());
                    }
                }
                progress.rows += 1;
                progress.wire += 7 + cells
                    .iter()
                    .map(|v| 4 + v.map_or(0, str::len) as u64)
                    .sum::<u64>();
                progress.disk = previous_disk
                    + csv.as_ref().map_or(0, |b| {
                        if b.size > crate::csv_export::MEMORY_LIMIT {
                            b.size
                        } else {
                            0
                        }
                    });
                if progress.rows == 1 || last.elapsed() >= Duration::from_millis(150) {
                    if let Some(ch) = &channel {
                        let _ = ch.send(*progress);
                    }
                    last = Instant::now();
                }
                if !show_row {
                    continue;
                }
                let bytes = cells
                    .iter()
                    .map(|cell| cell.map_or(0, str::len) + 8)
                    .sum::<usize>();
                if bytes > remaining_bytes {
                    result.truncated = true;
                    continue;
                }
                remaining_bytes -= bytes;
                progress.grid += bytes;
                result.rows.push(
                    cells
                        .into_iter()
                        .map(|cell| cell.map(str::to_owned))
                        .collect(),
                );
            }
            Ok(Some(QueryEvent::Complete(rows))) => {
                previous_disk = progress.disk;
                result.row_count = rows;
                let export = if let Some(builder) = csv.take() {
                    match builder.finish().await {
                        Ok(contents) => Some(Arc::new(contents)),
                        Err(error) => {
                            result.csv_error = Some(error.to_string());
                            None
                        }
                    }
                } else {
                    None
                };
                csv_results.push(export);
                statements.push(std::mem::take(&mut result));
            }
            Ok(None) => break None,
            Err(error) => break Some(error),
        }
    };

    Ok(ExecutionOutput {
        statements,
        csv: csv_results,
        error,
        ..ExecutionOutput::default()
    })
}

#[tauri::command]
pub async fn bulk_import(
    tab_id: u32,
    connection_id: Uuid,
    options: crate::bulk::Options,
    started: Channel<Uuid>,
    progress: Channel<crate::bulk::Progress>,
    files: State<'_, crate::bulk::Files>,
    session: State<'_, Session>,
) -> Result<crate::bulk::Summary, String> {
    let (cancel, rx) = mpsc::channel(1);
    let id = Uuid::new_v4();
    let (client, catalog, pid) = {
        let mut tabs = session.0.lock().await;
        let Some(TabConnection::Connected(tab)) = tabs.get_mut(&tab_id) else {
            return Err("Desconectado.".into());
        };
        if tab.info.id != connection_id
            || tab.active.is_some()
            || tab.catalog.policy.read_only
            || options.confirmation != tab.info.target.database
        {
            return Err("Confirme o banco e use uma sessão livre com permissão de escrita.".into());
        }
        let client = tab.client.clone().ok_or("Desconectado.")?;
        tab.active = Some(EditorActivity::Query(ActiveQuery { id, cancel }));
        (client, tab.catalog.clone(), tab.backend_pid)
    };
    let temporary = options.temporary.is_some();
    let result = async {
        started.send(id).map_err(|e| e.to_string())?;
        if catalog.transaction_state(pid).await != TransactionState::Idle {
            return Err("A importação exige uma sessão sem transação aberta.".into());
        }
        crate::bulk::run(&client, options, &files, &progress, rx).await
    }
    .await;
    if let Some(TabConnection::Connected(tab)) = session.0.lock().await.get_mut(&tab_id) {
        tab.active = None;
        tab.last_used = Instant::now();
        if temporary || result.is_err() {
            tab.reusable = false
        }
    }
    result
}
