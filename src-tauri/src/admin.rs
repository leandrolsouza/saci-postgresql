use crate::{
    catalog::{catalog_query, CatalogConnection, CatalogScope},
    database::Session,
    i18n::tr,
};
use serde_json::Value;
use tauri::State;

const ACTIVITY: &str = r#"
WITH me AS (SELECT rolsuper AS admin FROM pg_catalog.pg_roles WHERE rolname=current_user)
SELECT a.pid,a.usename AS username,a.application_name AS app,a.state,
 a.backend_start::text AS started,a.state_change::text AS changed,
 CASE WHEN a.state IS NOT NULL THEN a.query END AS sql,
 CASE WHEN a.state IS NOT NULL THEN floor(extract(epoch from clock_timestamp()-CASE WHEN a.state='active' THEN a.query_start ELSE a.state_change END))::bigint END AS seconds,
 floor(extract(epoch from clock_timestamp()-a.xact_start))::bigint AS age,
 a.wait_event AS wait,pg_catalog.pg_blocking_pids(a.pid) AS blockers,
 (a.backend_type='client backend' AND a.backend_start IS NOT NULL AND a.state_change IS NOT NULL
 AND (me.admin OR (NOT u.rolsuper AND (pg_has_role(a.usesysid,'USAGE') OR pg_has_role('pg_signal_backend','USAGE'))))) AS allowed,
 has_function_privilege('pg_catalog.pg_cancel_backend(integer)','EXECUTE') AS cancel,
 EXISTS (SELECT FROM pg_catalog.pg_proc p WHERE p.pronamespace='pg_catalog'::regnamespace AND p.proname='pg_terminate_backend' AND has_function_privilege(p.oid,'EXECUTE')) AS terminate
FROM pg_catalog.pg_stat_activity a CROSS JOIN me LEFT JOIN pg_catalog.pg_roles u ON u.oid=a.usesysid
WHERE a.datname=current_database() AND a.pid<>pg_backend_pid()"#;

const HEALTH: &str = r#"
SELECT current_setting('max_connections')::int AS capacity,
 (SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend') AS connected,
 pg_database_size(current_database()) AS bytes,
 round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2) AS hit,
 (SELECT count(*) FROM pg_locks WHERE database=d.datid AND NOT granted) AS waiting
FROM pg_stat_database d WHERE datname=current_database()"#;
const TABLES: &str = r#"
SELECT schemaname AS schema,relname AS name,n_live_tup AS rows,pg_total_relation_size(relid) AS bytes,
 greatest(last_vacuum,last_autovacuum)::text AS vacuum,greatest(last_analyze,last_autoanalyze)::text AS analyze
FROM pg_stat_user_tables ORDER BY bytes DESC"#;
const INDEXES: &str = r#"
SELECT schemaname AS schema,relname AS name,indexrelname AS index,pg_relation_size(indexrelid) AS bytes,idx_scan AS scans,idx_tup_read AS reads
FROM pg_stat_user_indexes ORDER BY bytes DESC"#;

const OBJECTS: &str = r#"
SELECT 'database' AS kind,datname::text AS name FROM pg_database WHERE datallowconn AND has_database_privilege(oid,'CONNECT')
UNION ALL SELECT CASE WHEN rolcanlogin THEN 'user' ELSE 'role' END,rolname FROM pg_roles
UNION ALL SELECT 'extension',extname FROM pg_extension
UNION ALL SELECT CASE WHEN p.prokind='p' THEN 'procedure' ELSE 'function' END,
 format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND has_schema_privilege(n.oid,'USAGE')
UNION ALL SELECT CASE WHEN t.typtype='d' THEN 'domain' ELSE 'type' END,format('%I.%I',n.nspname,t.typname)
 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
 WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND has_schema_privilege(n.oid,'USAGE')
 AND t.typcategory<>'A' AND (t.typrelid=0 OR EXISTS(SELECT FROM pg_class c WHERE c.oid=t.typrelid AND c.relkind='c'))
UNION ALL SELECT 'sequence',format('%I.%I',schemaname,sequencename) FROM pg_sequences WHERE has_schema_privilege(schemaname,'USAGE')
ORDER BY 1,2"#;

const DEPS: &str = r#"
SELECT DISTINCT 'out' AS direction,pg_describe_object(d.refclassid,d.refobjid,d.refobjsubid) AS name
FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=$1
UNION SELECT 'in',pg_describe_object(d.classid,d.objid,d.objsubid)
FROM pg_depend d WHERE d.refclassid='pg_class'::regclass AND d.refobjid=$1
UNION SELECT 'out',pg_describe_object(d.refclassid,d.refobjid,d.refobjsubid)
FROM pg_rewrite r JOIN pg_depend d ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid
WHERE r.ev_class=$1 AND d.refclassid='pg_class'::regclass AND d.refobjid<>$1 ORDER BY 1,2"#;

async fn statements(c: &CatalogConnection) -> Result<Vec<Value>, String> {
    // Resolve the installed view independently of search_path and server version.
    let metadata = catalog_query(
        c,
        r#"
        /* saci-performance */ SELECT pg_catalog.quote_ident(n.nspname),
               bool_or(a.attname='total_exec_time'), bool_or(a.attname='toplevel'),
               bool_or(a.attname='stats_since')
        FROM pg_catalog.pg_extension e
        JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace
        JOIN pg_catalog.pg_class v ON v.relnamespace=n.oid AND v.relname=e.extname
        JOIN pg_catalog.pg_attribute a ON a.attrelid=v.oid
        WHERE e.extname='pg_stat_statements' GROUP BY n.nspname"#,
        &[],
    )
    .await?;
    let Some(meta) = metadata.first() else {
        return Err(tr(
            "pg_stat_statements is not installed in this database. Ask the administrator to enable it.",
            "pg_stat_statements não está instalado neste banco. Solicite a ativação ao administrador.",
        ).into());
    };
    let schema: String = meta.get(0);
    let total = if meta.get(1) {
        "total_exec_time"
    } else {
        "total_time"
    };
    let level = if meta.get(2) { "toplevel" } else { "true" };
    let since = if meta.get(3) {
        "stats_since::text"
    } else {
        "NULL::text"
    };
    let query = if c.policy.private {
        "NULL::text"
    } else {
        "s.query"
    };
    let sql = format!(
        r#"
        /* saci-performance */ SELECT row_to_json(r) FROM (
          SELECT s.userid::bigint AS userid, s.queryid::text AS id, {level} AS top, {since} AS since,
                 left({query},4096) AS sql, coalesce(length({query})>4096,false) AS truncated,
                 calls, {total} AS total, shared_blks_read AS reads
          FROM {schema}.pg_stat_statements s
          WHERE dbid=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
            AND queryid IS NOT NULL AND calls>0
            AND (s.query IS NULL OR ltrim(s.query) NOT LIKE '/* saci-performance */%')
          ORDER BY {total} DESC LIMIT 10001
        ) r"#
    );
    let rows = catalog_query(c, &sql, &[]).await?;
    Ok(rows.into_iter().map(|row| row.get(0)).collect())
}

async fn report(
    c: &CatalogConnection,
    section: &str,
    oid: Option<u32>,
) -> Result<Vec<Value>, String> {
    let sql = match section {
        "statements" => return statements(c).await,
        "activity" => format!("{} ORDER BY age DESC NULLS LAST,pid", ACTIVITY),
        "health" => HEALTH.into(),
        "tables" => TABLES.into(),
        "indexes" => INDEXES.into(),
        "objects" => OBJECTS.into(),
        "dependencies" if oid.is_some() => DEPS.into(),
        "permissions" if oid.is_some() => include_str!("permissions.sql").into(),
        _ => return Err(tr("Invalid report.", "Relatório inválido.").into()),
    };
    let sql = format!("SELECT row_to_json(report) FROM ({sql}) report");
    let rows = if matches!(section, "dependencies" | "permissions") {
        catalog_query(c, &sql, &[&oid]).await?
    } else {
        catalog_query(c, &sql, &[]).await?
    };
    Ok(rows
        .into_iter()
        .map(|r| {
            let mut v: Value = r.get(0);
            if section == "activity" {
                if c.policy.read_only {
                    v["allowed"] = false.into();
                }
                if c.policy.private {
                    v["sql"] = Value::Null;
                }
            }
            v
        })
        .collect())
}

#[tauri::command]
pub async fn admin_report(
    scope: CatalogScope,
    section: String,
    oid: Option<u32>,
    session: State<'_, Session>,
) -> Result<Vec<Value>, String> {
    let c = scope.resolve(&session).await?;
    report(&c, &section, oid).await
}

#[derive(serde::Deserialize)]
pub struct Action {
    pid: i32,
    started: String,
    changed: String,
    terminate: bool,
    database: String,
    confirmation: String,
}

async fn signal(c: &CatalogConnection, a: Action) -> Result<(), String> {
    let refused = tr(
        "Session changed or action unavailable. Refresh and review the target.",
        "A sessão mudou ou a ação está indisponível. Atualize e confira o alvo.",
    );
    if c.policy.read_only || a.confirmation != format!("{} {}", a.database, a.pid) {
        return Err(refused.into());
    }
    let (function, permission) = if a.terminate {
        ("pg_terminate_backend", "terminate")
    } else {
        ("pg_cancel_backend", "cancel AND state='active'")
    };
    let sql=format!("SELECT pg_catalog.{function}(pid) FROM ({}) target WHERE allowed AND {permission} AND pid=$1 AND started=$2 AND changed=$3 AND current_database()::text=$4",ACTIVITY);
    let rows = catalog_query(c, &sql, &[&a.pid, &a.started, &a.changed, &a.database]).await?;
    if rows.first().is_some_and(|r| r.get::<_, bool>(0)) {
        Ok(())
    } else {
        Err(refused.into())
    }
}

#[tauri::command]
pub async fn admin_signal(
    scope: CatalogScope,
    action: Action,
    session: State<'_, Session>,
) -> Result<(), String> {
    let c = scope.resolve(&session).await?;
    signal(&c, action).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{open_client, qa_config};

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn permission_sources() {
        let client = open_client(&qa_config()).await.unwrap();
        client
            .batch_execute(
                "BEGIN;
            CREATE ROLE saci_group;
            CREATE ROLE saci_reader LOGIN IN ROLE saci_group;
            CREATE ROLE saci_blocked NOINHERIT IN ROLE saci_group;
            CREATE SCHEMA saci_acl;
            CREATE TABLE saci_acl.items(id int, note text);
            GRANT USAGE ON SCHEMA saci_acl TO saci_group;
            GRANT SELECT ON saci_acl.items TO saci_group;
            GRANT UPDATE(id) ON saci_acl.items TO saci_reader;
            GRANT INSERT ON saci_acl.items TO PUBLIC;",
            )
            .await
            .unwrap();
        let sql = format!(
            "SELECT row_to_json(p) FROM ({}) p WHERE name=$2",
            include_str!("permissions.sql")
        );
        let oid: u32 = client
            .query_one("SELECT 'saci_acl.items'::regclass::oid", &[])
            .await
            .unwrap()
            .get(0);
        let reader: Value = client
            .query_one(&sql, &[&oid, &"saci_reader"])
            .await
            .unwrap()
            .get(0);
        assert!(reader["effective"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "USAGE"));
        assert_eq!(reader["partial"][0], "UPDATE");
        assert!(reader["grants"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!({"privilege":"SELECT","source":"saci_group"})));
        let blocked: Value = client
            .query_one(&sql, &[&oid, &"saci_blocked"])
            .await
            .unwrap()
            .get(0);
        assert_eq!(blocked["effective"], serde_json::json!(["INSERT"]));
        assert!(blocked["grants"][0]["source"].is_null());
        client.batch_execute("ROLLBACK").await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa without pg_stat_statements"]
    async fn missing_statements_extension() {
        let c = CatalogConnection::new(qa_config(), &Default::default());
        let error = report(&c, "statements", None).await.unwrap_err();
        assert!(error.contains("pg_stat_statements"));
        assert_eq!(report(&c, "health", None).await.unwrap().len(), 1);
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa with pg_stat_statements"]
    async fn statement_metrics() {
        let config = qa_config();
        let c = CatalogConnection::new(config.clone(), &Default::default());
        let client = open_client(&config).await.unwrap();
        client
            .batch_execute("SELECT 42 AS saci_performance_probe")
            .await
            .unwrap();
        let rows = report(&c, "statements", None).await.unwrap();
        let row = rows
            .iter()
            .find(|r| {
                r["sql"]
                    .as_str()
                    .is_some_and(|s| s.contains("saci_performance_probe"))
            })
            .unwrap();
        assert!(row["id"].is_string() && row["calls"].as_u64().unwrap() > 0);
        assert!(row["userid"].is_u64());
        assert!(row["total"].is_number() && row["reads"].is_number());
        let mut policy = c.policy.clone();
        policy.private = true;
        let private = CatalogConnection::new(config, &policy);
        assert!(statements(&private)
            .await
            .unwrap()
            .iter()
            .all(|r| r["sql"].is_null()));
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn monitor_and_cancel_blocked_query() {
        let config = qa_config();
        let c = CatalogConnection::new(config.clone(), &Default::default());
        let a = open_client(&config).await.unwrap();
        let b = open_client(&config).await.unwrap();
        async fn pid(client: &tokio_postgres::Client) -> i32 {
            client
                .query_one("select pg_backend_pid()", &[])
                .await
                .unwrap()
                .get::<_, i32>(0)
        }
        let owner = pid(&a).await;
        let waiter = pid(&b).await;
        a.batch_execute("begin;select pg_advisory_xact_lock(414241)")
            .await
            .unwrap();
        let waiting =
            tokio::spawn(async move { b.batch_execute("select pg_advisory_lock(414241)").await });
        for name in ["health", "tables", "indexes", "objects", "dependencies"] {
            report(&c, name, Some(1259)).await.unwrap();
        }
        let mut found = None;
        for _ in 0..40 {
            found = report(&c, "activity", None)
                .await
                .unwrap()
                .into_iter()
                .find(|v| v["pid"] == waiter && v["blockers"][0] == owner);
            if found.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let v = found.unwrap();
        assert_eq!(v["allowed"], true);
        let action = || Action {
            pid: waiter,
            started: v["started"].as_str().unwrap().into(),
            changed: v["changed"].as_str().unwrap().into(),
            database: "saci_qa".into(),
            confirmation: format!("saci_qa {waiter}"),
            terminate: false,
        };
        let mut stale = action();
        stale.changed.clear();
        assert!(signal(&c, stale).await.is_err());
        let limited = open_client(&config).await.unwrap();
        limited
            .batch_execute("BEGIN READ ONLY; SET LOCAL ROLE pg_read_all_data")
            .await
            .unwrap();
        let other = limited
            .query_one(
                &format!("SELECT row_to_json(s) FROM ({ACTIVITY}) s WHERE pid=$1"),
                &[&waiter],
            )
            .await
            .unwrap()
            .get::<_, Value>(0);
        assert_ne!(other["allowed"], true);
        assert!(other["sql"].is_null());
        limited.batch_execute("ROLLBACK").await.unwrap();
        signal(&c, action()).await.unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(3), waiting)
                .await
                .unwrap()
                .unwrap()
                .is_err()
        );
        a.batch_execute("rollback").await.unwrap();
    }
}
