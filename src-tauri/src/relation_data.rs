use crate::i18n::tr;
use std::time::Duration;

use futures_util::{pin_mut, TryStreamExt};
use serde::{Deserialize, Serialize};
use tauri::State;
use tokio_postgres::{error::SqlState, types::ToSql, Client, Row, Statement, Transaction};

use crate::{
    catalog::{catalog_query, columns, quote_identifier, CatalogConnection, CatalogScope, Column},
    database::{postgres_error, Session, MAX_RESULT_BYTES},
};

#[derive(Deserialize, Serialize)]
pub struct RelationTarget {
    schema: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRequest {
    relation: RelationTarget,
    page_size: u16,
    offset: u32,
    sort: Option<Sort>,
    filters: Vec<Filter>,
}

#[derive(Deserialize)]
struct Sort {
    column: i16,
    direction: Direction,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Direction {
    Asc,
    Desc,
}

#[derive(Deserialize)]
struct Filter {
    column: i16,
    #[serde(flatten)]
    predicate: Predicate,
}

#[derive(Deserialize)]
#[serde(tag = "operator", content = "value", rename_all = "camelCase")]
enum Predicate {
    Equals(String),
    Contains(String),
    IsNull,
    IsNotNull,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationPage {
    oid: u32,
    columns: Vec<Column>,
    rows: Vec<Vec<Option<String>>>,
    has_next: bool,
    edit: Option<EditMetadata>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EditMetadata {
    oid: u32,
    layout: String,
    primary_key: Vec<i16>,
    update_columns: Vec<i16>,
    insert_columns: Option<Vec<i16>>,
    required_columns: Vec<i16>,
    can_delete: bool,
}

const RELATION_METADATA: &str = "SELECT c.oid, ARRAY(
         SELECT k.attnum
           FROM pg_catalog.pg_index AS i
           CROSS JOIN LATERAL pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, position)
          WHERE i.indrelid = c.oid AND i.indisprimary AND i.indisvalid AND k.position <= i.indnkeyatts
          ORDER BY k.position
     ), (c.relkind = 'p' OR (c.relkind = 'r' AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_inherits WHERE inhparent = c.oid
     ))) AND n.nspname NOT IN ('pg_catalog', 'information_schema'),
     pg_catalog.has_table_privilege(c.oid, 'SELECT')
       AND NOT pg_catalog.current_setting('transaction_read_only')::boolean
       AND NOT pg_catalog.pg_is_in_recovery(),
     ARRAY(SELECT a.attnum FROM pg_catalog.pg_attribute AS a
            WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              AND a.attgenerated = '' AND a.attidentity <> 'a' ORDER BY a.attnum),
     (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.attnum, a.attname, a.atttypid,
                a.atttypmod, a.attcollation, a.attgenerated, a.attidentity, a.attnotnull, a.atthasdef)
                ORDER BY a.attnum)::text FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
     ARRAY(SELECT a.attnum FROM pg_catalog.pg_attribute AS a
            WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              AND a.attgenerated = '' AND a.attidentity = '' AND a.attnotnull AND NOT a.atthasdef
            ORDER BY a.attnum),
     pg_catalog.has_table_privilege(c.oid, 'UPDATE')
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite WHERE ev_class = c.oid AND ev_type = '2'),
     pg_catalog.has_table_privilege(c.oid, 'INSERT')
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite WHERE ev_class = c.oid AND ev_type = '3'),
     pg_catalog.has_table_privilege(c.oid, 'DELETE')
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite WHERE ev_class = c.oid AND ev_type = '4'),
     ARRAY(SELECT pg_catalog.pg_get_expr(d.adbin, d.adrelid) FROM pg_catalog.pg_attrdef AS d
            WHERE d.adrelid = c.oid ORDER BY d.adnum)
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2
        AND c.relkind IN ('r', 'p', 'f', 'v', 'm') AND c.relpersistence <> 't'
        AND n.nspname !~ '^pg_(toast|temp)(_|$)'
        AND pg_catalog.has_schema_privilege(c.relnamespace, 'USAGE')";

fn edit_metadata(row: &Row) -> Option<EditMetadata> {
    let primary_key: Vec<i16> = row.get(1);
    if !row.get::<_, bool>(2) || !row.get::<_, bool>(3) || primary_key.is_empty() {
        return None;
    }
    let update_columns: Vec<i16> = if row.get(7) { row.get(4) } else { Vec::new() };
    let insert_columns = row.get::<_, bool>(8).then(|| row.get(4));
    let can_delete = row.get(9);
    (!update_columns.is_empty() || insert_columns.is_some() || can_delete).then(|| EditMetadata {
        oid: row.get(0),
        layout: format!(
            "{primary_key:?}:{}:{:?}",
            row.get::<_, String>(5),
            row.get::<_, Vec<String>>(10)
        ),
        primary_key,
        update_columns,
        insert_columns,
        required_columns: row.get(6),
        can_delete,
    })
}

impl RelationTarget {
    pub(crate) fn qualified_name(&self) -> String {
        format!(
            "{}.{}",
            quote_identifier(&self.schema),
            quote_identifier(&self.name)
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueryEditTarget {
    relation: RelationTarget,
    edit: EditMetadata,
    columns: Vec<Column>,
    value_context: Vec<String>,
}

// Text values used as keys must be interpreted under the same settings on both connections.
pub(crate) const VALUE_CONTEXT_SQL: &str = "ARRAY[current_user::text,
    pg_catalog.current_setting('DateStyle'), pg_catalog.current_setting('TimeZone'),
    pg_catalog.current_setting('IntervalStyle'), pg_catalog.current_setting('extra_float_digits'),
    pg_catalog.current_setting('bytea_output'), pg_catalog.current_setting('lc_monetary'),
    pg_catalog.current_setting('lc_time'), pg_catalog.current_setting('timezone_abbreviations'),
    pg_catalog.current_setting('array_nulls'), pg_catalog.current_setting('xmloption')]
    || pg_catalog.current_schemas(true)::text[]";

pub(crate) async fn query_edit_target(
    catalog: &CatalogConnection,
    oid: u32,
    projection: &[i16],
    key_columns: &[i16],
    value_context: Vec<String>,
) -> Option<QueryEditTarget> {
    let identity = catalog_query(
        catalog,
        &format!(
            "SELECT n.nspname::text, c.relname::text FROM pg_catalog.pg_class AS c
           JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
          WHERE c.oid = $1 AND ({VALUE_CONTEXT_SQL}) = $2::text[]"
        ),
        &[&oid, &value_context],
    )
    .await
    .ok()?;
    let identity = identity.first()?;
    let relation = RelationTarget {
        schema: identity.get(0),
        name: identity.get(1),
    };
    let metadata = catalog_query(
        catalog,
        RELATION_METADATA,
        &[&relation.schema, &relation.name],
    )
    .await
    .ok()?;
    let mut edit = edit_metadata(metadata.first()?)?;
    if edit.oid != oid || !edit.primary_key.iter().all(|key| key_columns.contains(key)) {
        return None;
    }
    edit.update_columns
        .retain(|column| projection.contains(column));
    if edit.update_columns.is_empty() {
        return None;
    }
    edit.insert_columns = None;
    edit.can_delete = false;
    let columns = columns(catalog, oid).await.ok()?;
    let columns = projection
        .iter()
        .map(|number| {
            columns
                .iter()
                .find(|column| column.number == *number)
                .cloned()
        })
        .collect::<Option<_>>()?;
    Some(QueryEditTarget {
        relation,
        edit,
        columns,
        value_context,
    })
}

fn column_name(column: &Column) -> String {
    format!("data.{}", quote_identifier(&column.name))
}

fn rendered_value(name: &str) -> String {
    format!("CASE WHEN {name} IS DISTINCT FROM NULL THEN pg_catalog.format('%s', {name}) END")
}

async fn fetch_page(
    client: &Client,
    statement: &Statement,
    params: &[&(dyn ToSql + Sync)],
    page_size: usize,
) -> Result<(Vec<Vec<Option<String>>>, bool), String> {
    let stream = client
        .query_raw(statement, params.iter().copied())
        .await
        .map_err(postgres_error)?;
    pin_mut!(stream);
    let mut rows = Vec::new();
    let mut remaining = MAX_RESULT_BYTES;
    while let Some(row) = stream.try_next().await.map_err(postgres_error)? {
        if rows.len() == page_size {
            return Ok((rows, true));
        }
        let cells: Vec<Option<String>> = row.try_get(0).map_err(postgres_error)?;
        let bytes = cells
            .iter()
            .map(|cell| cell.as_ref().map_or(0, String::len) + 8)
            .sum();
        remaining = remaining.checked_sub(bytes).ok_or(tr("This page exceeds the display limit. Reduce the page size or apply a filter.", "A página excedeu o limite de exibição. Reduza o tamanho da página ou aplique um filtro."))?;
        rows.push(cells);
    }
    Ok((rows, false))
}

#[cfg(test)]
mod integration {
    use super::*;
    use crate::database::{open_client, qa_config};
    use serde_json::json;
    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn filters_pagination_and_stale_edits() {
        let config = qa_config();
        let other = open_client(&config).await.unwrap();
        let catalog = std::sync::Arc::new(CatalogConnection::new(config, &Default::default()));
        let name = format!("sample_{}", uuid::Uuid::new_v4().simple());
        let relation = json!({"schema":"public","name":name});
        other.batch_execute(&format!("create table public.{name}(id int primary key,v text); insert into public.{name} values(1,'a'),(2,'b'),(3,'a'),(4,'a')")).await.unwrap();
        let request=serde_json::from_value(json!({"relation":relation,"pageSize":1,"offset":1,"filters":[{"column":2,"operator":"equals","value":"a"}]})).unwrap();
        let page = read_page(catalog.clone(), request).await.unwrap();
        assert!(page.has_next);
        assert_eq!(page.rows[0][0].as_deref(), Some("3"));
        let edit = page.edit.unwrap();
        other
            .batch_execute(&format!("update public.{name} set v='modified' where id=3"))
            .await
            .unwrap();
        let req=serde_json::from_value(json!({"relation":relation,"oid":edit.oid,"layout":edit.layout,"changes":[{"kind":"update","original":page.rows[0],"values":[{"column":2,"value":"overwrite"}]}]})).unwrap();
        let result = save_changes(catalog, req).await;
        let value: String = other
            .query_one(&format!("select v from public.{name} where id=3"), &[])
            .await
            .unwrap()
            .get(0);
        other
            .batch_execute(&format!("drop table public.{name}"))
            .await
            .unwrap();
        assert!(result.is_err());
        assert_eq!(value, "modified");
    }
}

#[tauri::command]
pub async fn read_relation_page(
    scope: CatalogScope,
    request: PageRequest,
    session: State<'_, Session>,
) -> Result<RelationPage, String> {
    if !(1..=200).contains(&request.page_size) {
        return Err(tr("Invalid page size.", "Tamanho de página inválido.").into());
    }
    let catalog = scope.resolve(&session).await?;
    read_page(catalog, request).await
}

async fn read_page(
    catalog: std::sync::Arc<CatalogConnection>,
    request: PageRequest,
) -> Result<RelationPage, String> {
    let metadata = catalog_query(
        &catalog,
        RELATION_METADATA,
        &[&request.relation.schema, &request.relation.name],
    )
    .await?;
    let relation = metadata.first().ok_or(tr(
        "The table or view is unavailable on this connection.",
        "A tabela ou view não está disponível nesta conexão.",
    ))?;
    let columns = columns(&catalog, relation.get(0)).await?;
    let primary_key: Vec<i16> = relation.get(1);
    let lookup = |number| {
        columns
            .iter()
            .find(|column| column.number == number)
            .ok_or(tr(
                "A selected column is no longer available.",
                "Uma coluna selecionada não está mais disponível.",
            ))
    };
    if request.filters.len() > columns.len() {
        return Err(tr(
            "The query has too many filters for this table or view.",
            "A consulta contém filtros demais para esta tabela ou view.",
        )
        .into());
    }

    let mut params: Vec<&(dyn ToSql + Sync)> = Vec::new();
    let mut predicates = Vec::new();
    for filter in &request.filters {
        let name = column_name(lookup(filter.column)?);
        let condition = match &filter.predicate {
            Predicate::IsNull => format!("{name} IS NOT DISTINCT FROM NULL"),
            Predicate::IsNotNull => format!("{name} IS DISTINCT FROM NULL"),
            Predicate::Equals(value) => {
                params.push(value);
                format!(
                    "{} COLLATE pg_catalog.\"C\" = ${}::text",
                    rendered_value(&name),
                    params.len()
                )
            }
            Predicate::Contains(value) => {
                params.push(value);
                format!(
                    "pg_catalog.strpos(pg_catalog.lower({}), pg_catalog.lower(${}::text)) > 0",
                    rendered_value(&name),
                    params.len()
                )
            }
        };
        predicates.push(condition);
    }
    let condition = if predicates.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", predicates.join(" AND "))
    };
    let limit = i64::from(request.page_size) + 1;
    let offset = i64::from(request.offset);
    params.extend([&limit as &(dyn ToSql + Sync), &offset]);

    let projection = columns
        .iter()
        .map(|column| rendered_value(&column_name(column)))
        .collect::<Vec<_>>()
        .join(", ");
    let source = request.relation.qualified_name();
    let sort = request
        .sort
        .as_ref()
        .map(|sort| {
            lookup(sort.column).map(|column| {
                (
                    column_name(column),
                    match sort.direction {
                        Direction::Asc => "ASC",
                        Direction::Desc => "DESC",
                    },
                )
            })
        })
        .transpose()?;
    let tie_breakers = if primary_key.is_empty() {
        // Equal displayed rows are interchangeable for the viewer.
        vec!["1".into()]
    } else {
        primary_key
            .into_iter()
            .map(|number| lookup(number).map(column_name))
            .collect::<Result<Vec<_>, _>>()?
    };
    let sql = |sort_as_text| {
        let mut order = Vec::new();
        if let Some((name, direction)) = &sort {
            let expression = if sort_as_text {
                rendered_value(name)
            } else {
                name.clone()
            };
            order.push(format!("{expression} {direction} NULLS LAST"));
        }
        order.extend(tie_breakers.iter().cloned());
        format!("SELECT ARRAY[{projection}]::text[] COLLATE pg_catalog.\"C\" FROM {source} AS data{condition} ORDER BY {} LIMIT ${} OFFSET ${}",
            order.join(", "), params.len() - 1, params.len())
    };

    let client = catalog.data_client().await?;
    let (rows, has_next) = tokio::time::timeout(Duration::from_secs(12), async {
        let statement = match client.prepare(&sql(false)).await {
            Err(error) if sort.is_some() && error.code() == Some(&SqlState::UNDEFINED_FUNCTION) => {
                client.prepare(&sql(true)).await.map_err(postgres_error)?
            }
            prepared => prepared.map_err(postgres_error)?,
        };
        fetch_page(&client, &statement, &params, usize::from(request.page_size)).await
    })
    .await
    .map_err(|_| {
        tr(
            "The database timed out. Try applying a filter or reducing the page size.",
            "O banco não respondeu a tempo. Tente aplicar um filtro ou reduzir a página.",
        )
    })??;
    Ok(RelationPage {
        oid: relation.get(0),
        columns,
        rows,
        has_next,
        edit: if catalog.policy.read_only {
            None
        } else {
            edit_metadata(relation)
        },
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyChangesRequest {
    relation: RelationTarget,
    oid: u32,
    layout: String,
    changes: Vec<Change>,
    projection: Option<Vec<i16>>,
    value_context: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Change {
    Update {
        original: Vec<Option<String>>,
        values: Vec<EditedValue>,
    },
    Insert {
        values: Vec<EditedValue>,
    },
    Delete {
        original: Vec<Option<String>>,
    },
}

#[derive(Deserialize)]
struct EditedValue {
    column: i16,
    value: Option<String>,
}

#[derive(Clone)]
struct WriteColumn {
    number: i16,
    name: String,
    data_type: String,
}

fn row_condition<'a>(
    meta: &EditMetadata,
    columns: &[WriteColumn],
    original: &'a Vec<Option<String>>,
    params: &mut Vec<&'a (dyn ToSql + Sync)>,
) -> Result<String, String> {
    if original.len() != columns.len() {
        return Err(tr(
            "The original row data is incomplete.",
            "Os dados originais da linha estão incompletos.",
        )
        .into());
    }
    // Match the values the grid read, including types such as json without native equality.
    params.push(original);
    let projection = columns
        .iter()
        .map(|column| rendered_value(&format!("data.{}", column.name)))
        .collect::<Vec<_>>()
        .join(", ");
    let mut conditions = vec![format!(
        "ARRAY[{projection}]::text[] COLLATE pg_catalog.\"C\" = $1::text[]"
    )];
    for key in &meta.primary_key {
        let (index, column) = columns
            .iter()
            .enumerate()
            .find(|(_, column)| column.number == *key)
            .ok_or(tr(
                "The primary key changed. Refresh the data and review the changes.",
                "A chave primária mudou. Atualize os dados e revise as alterações.",
            ))?;
        params.push(&original[index]);
        conditions.push(format!(
            "data.{} = (${}::text)::{}",
            column.name,
            params.len(),
            column.data_type
        ));
    }
    Ok(conditions.join(" AND "))
}

fn typed_values<'a, 'b>(
    columns: &'b [WriteColumn],
    allowed: &[i16],
    values: &'a [EditedValue],
    params: &mut Vec<&'a (dyn ToSql + Sync)>,
) -> Result<Vec<(&'b str, String)>, String> {
    values
        .iter()
        .enumerate()
        .map(|(index, value)| {
            let column = columns
                .iter()
                .find(|column| column.number == value.column)
                .filter(|column| allowed.contains(&column.number))
                .filter(|_| {
                    !values[..index]
                        .iter()
                        .any(|previous| previous.column == value.column)
                })
                .ok_or(tr(
                    "A column is invalid for this change.",
                    "Há uma coluna inválida para esta alteração.",
                ))?;
            params.push(&value.value);
            Ok((
                column.name.as_str(),
                format!("(${}::text)::{}", params.len(), column.data_type),
            ))
        })
        .collect()
}

async fn apply_change(
    tx: &Transaction<'_>,
    source: &str,
    meta: &EditMetadata,
    columns: &[WriteColumn],
    change: &Change,
) -> Result<(), String> {
    let mut params: Vec<&(dyn ToSql + Sync)> = Vec::new();
    let sql = match change {
        Change::Update { original, values } if !values.is_empty() => {
            let condition = row_condition(meta, columns, original, &mut params)?;
            let assignments = typed_values(columns, &meta.update_columns, values, &mut params)?
                .into_iter()
                .map(|(column, value)| format!("{column} = {value}"))
                .collect::<Vec<_>>();
            format!(
                "UPDATE {source} AS data SET {} WHERE {condition}",
                assignments.join(", ")
            )
        }
        Change::Insert { values } => {
            let allowed = meta.insert_columns.as_ref().ok_or(tr(
                "This connection cannot insert rows into this table.",
                "A conexão não pode inserir linhas nesta tabela.",
            ))?;
            if values.is_empty() {
                format!("INSERT INTO {source} DEFAULT VALUES")
            } else {
                let (names, expressions): (Vec<_>, Vec<_>) =
                    typed_values(columns, allowed, values, &mut params)?
                        .into_iter()
                        .unzip();
                format!(
                    "INSERT INTO {source} ({}) VALUES ({})",
                    names.join(", "),
                    expressions.join(", ")
                )
            }
        }
        Change::Delete { original } if meta.can_delete => {
            let condition = row_condition(meta, columns, original, &mut params)?;
            format!("DELETE FROM {source} AS data WHERE {condition}")
        }
        _ => {
            return Err(tr(
                "This change is not allowed on the table.",
                "Esta alteração não é permitida na tabela.",
            )
            .into())
        }
    };
    if tx.execute(&sql, &params).await.map_err(postgres_error)? != 1 {
        return Err(match change {
            Change::Insert { .. } => tr("The database did not insert the row.", "O banco não inseriu a linha."),
            _ => tr("The row was changed, deleted, or is no longer accessible. Refresh the data and review the edit.", "A linha foi alterada, excluída ou deixou de estar acessível. Atualize os dados e revise a edição."),
        }.into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ApplyOutcome {
    Applied,
    Unconfirmed,
}

#[tauri::command]
pub async fn apply_relation_changes(
    scope: CatalogScope,
    request: ApplyChangesRequest,
    session: State<'_, Session>,
) -> Result<ApplyOutcome, String> {
    if !(1..=200).contains(&request.changes.len()) {
        return Err(tr(
            "Submit 1 to 200 changes at a time.",
            "Envie de 1 a 200 alterações por vez.",
        )
        .into());
    }
    let catalog = if request.projection.is_some() {
        scope.resolve_idle_editor(&session).await?
    } else {
        scope.resolve(&session).await?
    };
    save_changes(catalog, request).await
}

async fn save_changes(
    catalog: std::sync::Arc<CatalogConnection>,
    request: ApplyChangesRequest,
) -> Result<ApplyOutcome, String> {
    if catalog.policy.read_only {
        return Err(tr("Read-only connection.", "Conexão somente leitura.").into());
    }
    // A grade confirma sua própria transação, independentemente da sessão do editor SQL.
    let mut client = catalog.open_editor().await?;
    let tx = client.transaction().await.map_err(postgres_error)?;
    tx.batch_execute("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '10s'; SET LOCAL idle_in_transaction_session_timeout = '15s'")
        .await.map_err(postgres_error)?;
    let source = request.relation.qualified_name();
    let relation_params: &[&(dyn ToSql + Sync)] =
        &[&request.relation.schema, &request.relation.name];
    let stale = tr("The table changed or is no longer editable. Refresh the data and review the changes.", "A tabela mudou ou deixou de estar disponível para edição. Atualize os dados e revise as alterações.");
    let edit = async {
        let initial = tx
            .query_opt(RELATION_METADATA, relation_params)
            .await
            .map_err(postgres_error)?;
        if initial
            .as_ref()
            .and_then(edit_metadata)
            .is_none_or(|meta| meta.oid != request.oid || meta.layout != request.layout)
        {
            return Err(stale.into());
        }
        tx.batch_execute(&format!("LOCK TABLE {source} IN ROW EXCLUSIVE MODE"))
            .await
            .map_err(postgres_error)?;
        // A relação pode ter sido substituída enquanto a transação aguardava o lock.
        let row = tx
            .query_opt(RELATION_METADATA, relation_params)
            .await
            .map_err(postgres_error)?;
        let meta = row
            .as_ref()
            .and_then(edit_metadata)
            .filter(|meta| meta.oid == request.oid && meta.layout == request.layout)
            .ok_or(stale)?;
        let columns: Vec<_> = tx.query(
            "SELECT attnum, attname::text, pg_catalog.format_type(atttypid, NULL)
               FROM pg_catalog.pg_attribute WHERE attrelid = $1 AND attnum > 0 AND NOT attisdropped ORDER BY attnum",
            &[&meta.oid],
        ).await.map_err(postgres_error)?.into_iter().map(|row| WriteColumn {
            number: row.get(0), name: quote_identifier(row.get(1)), data_type: row.get(2),
        }).collect();
        let projected;
        let row_columns = if let Some(projection) = &request.projection {
            let context: Vec<String> = tx
                .query_one(&format!("SELECT {VALUE_CONTEXT_SQL}"), &[])
                .await
                .map_err(postgres_error)?
                .get(0);
            if request.value_context.as_ref() != Some(&context) {
                return Err(tr("Session settings changed. Run the query again before editing.", "As configurações da sessão mudaram. Execute a consulta novamente antes de editar.").into());
            }
            if !meta
                .primary_key
                .iter()
                .all(|number| projection.contains(number))
                || !request
                    .changes
                    .iter()
                    .all(|change| matches!(change, Change::Update { .. }))
            {
                return Err(tr(
                    "The result must include the primary key to edit rows.",
                    "O resultado precisa incluir a chave primária para editar as linhas.",
                )
                .into());
            }
            projected = projection
                .iter()
                .enumerate()
                .map(|(index, number)| {
                    columns
                        .iter()
                        .find(|column| {
                            column.number == *number && !projection[..index].contains(number)
                        })
                        .cloned()
                        .ok_or(stale)
                })
                .collect::<Result<Vec<_>, _>>()?;
            &projected
        } else {
            &columns
        };
        for (index, change) in request.changes.iter().enumerate() {
            apply_change(&tx, &source, &meta, row_columns, change)
                .await
                .map_err(|error| format!("{} {}: {error}", tr("Change", "Alteração"), index + 1))?;
        }
        Ok::<_, String>(())
    };
    match tokio::time::timeout(Duration::from_secs(30), edit).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => return Err(error),
        Err(_) => return Err(tr(
            "The database did not finish applying changes in time. The transaction was canceled.",
            "O banco não concluiu as alterações a tempo. A transação foi cancelada.",
        )
        .into()),
    }
    commit_changes(tx).await
}

pub(crate) async fn commit_changes(tx: Transaction<'_>) -> Result<ApplyOutcome, String> {
    match tokio::time::timeout(Duration::from_secs(12), tx.commit()).await {
        Ok(Ok(())) => Ok(ApplyOutcome::Applied),
        Ok(Err(error))
            if error.as_db_error().is_some_and(|db| {
                db.severity() == "ERROR" && db.code() != &SqlState::TRANSACTION_RESOLUTION_UNKNOWN
            }) =>
        {
            Err(postgres_error(error))
        }
        _ => Ok(ApplyOutcome::Unconfirmed),
    }
}
