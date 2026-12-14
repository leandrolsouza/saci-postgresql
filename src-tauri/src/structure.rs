use crate::{
    catalog::{catalog_query, quote_identifier, CatalogScope},
    database::{postgres_error, Session},
    i18n::tr,
    relation_data::{commit_changes, ApplyOutcome},
};
use serde_json::{json, Value};
use tauri::State;

const SNAPSHOT: &str = include_str!("structure.sql");

fn stale() -> String {
    tr(
        "Table unavailable or changed. Reopen the structure editor.",
        "Tabela indisponível ou alterada. Reabra o editor de estrutura.",
    )
    .into()
}

#[tauri::command]
pub async fn table_structure(
    scope: CatalogScope,
    oid: u32,
    session: State<'_, Session>,
) -> Result<Value, String> {
    let catalog = scope.resolve(&session).await?;
    let rows = catalog_query(&catalog, SNAPSHOT, &[&oid]).await?;
    let table: Value = rows.first().ok_or_else(stale)?.get(0);
    Ok(
        json!({"table":table, "readOnly":catalog.policy.read_only, "requireName":catalog.policy.require_name}),
    )
}

#[tauri::command]
pub async fn apply_table_structure(
    scope: CatalogScope,
    oid: u32,
    original: Value,
    statements: Vec<String>,
    confirmation: String,
    session: State<'_, Session>,
) -> Result<ApplyOutcome, String> {
    let catalog = scope.resolve(&session).await?;
    if catalog.policy.read_only {
        return Err(tr("Read-only connection.", "Conexão somente leitura.").into());
    }
    if statements.is_empty()
        || statements.iter().any(|s| {
            ![
                "ALTER TABLE ",
                "COMMENT ON ",
                "CREATE INDEX ",
                "CREATE UNIQUE INDEX ",
                "DROP INDEX ",
                "CREATE TRIGGER ",
                "DROP TRIGGER ",
            ]
            .iter()
            .any(|p| s.starts_with(p))
        })
    {
        return Err(tr(
            "Invalid structure change.",
            "Alteração de estrutura inválida.",
        )
        .into());
    }
    let _permit = catalog
        .slots
        .clone()
        .map(|slots| {
            slots.try_acquire_owned().map_err(|_| {
                tr(
                    "Query session limit reached.",
                    "Limite de sessões atingido.",
                )
            })
        })
        .transpose()?;
    let mut client = catalog.open_editor().await?;
    let tx = client.transaction().await.map_err(postgres_error)?;
    tx.batch_execute("SET LOCAL lock_timeout='3s'; SET LOCAL standard_conforming_strings=on")
        .await
        .map_err(postgres_error)?;
    if catalog.policy.timeout_seconds == 0 {
        tx.batch_execute("SET LOCAL statement_timeout='60s'")
            .await
            .map_err(postgres_error)?;
    }
    let schema = quote_identifier(original["schema"].as_str().ok_or_else(stale)?);
    let table = quote_identifier(original["name"].as_str().ok_or_else(stale)?);
    tx.execute(
        &format!("LOCK TABLE {schema}.{table} IN ACCESS EXCLUSIVE MODE"),
        &[],
    )
    .await
    .map_err(postgres_error)?;
    let current: Value = tx
        .query_opt(SNAPSHOT, &[&oid])
        .await
        .map_err(postgres_error)?
        .ok_or_else(stale)?
        .get(0);
    if current != original || (catalog.policy.require_name && current["database"] != confirmation) {
        return Err(stale());
    }
    for statement in statements {
        // Extended protocol rejects multiple commands in a single field.
        tx.execute(statement.as_str(), &[])
            .await
            .map_err(postgres_error)?;
    }
    commit_changes(tx).await
}
