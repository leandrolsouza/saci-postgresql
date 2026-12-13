use super::*;
use tauri::ipc::Channel;
use tokio_postgres::{IsolationLevel, Transaction};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    revision: String,
    database: String,
    ignore_indexes: bool,
    ignore_constraints: bool,
    ordered: Vec<usize>,
    renames: Vec<(usize, usize)>,
    preview: Vec<String>,
}

fn stale() -> String {
    tr(
        "The schema or migration plan changed. Compare again.",
        "O schema ou o plano de sincronização mudou. Compare novamente.",
    )
    .into()
}

// The webview supplies selection and review data only. Execute exclusively catalog-derived SQL.
fn verified_steps(
    mut result: Comparison,
    request: &Request,
    schema: &str,
) -> Result<Vec<String>, String> {
    if request.revision != result.revision || request.ordered.is_empty() {
        return Err(stale());
    }
    let mut consumed = BTreeSet::new();
    for &(new_id, old_id) in &request.renames {
        let new = result.changes.get(new_id).ok_or_else(stale)?;
        let old = result.changes.get(old_id).ok_or_else(stale)?;
        if !consumed.insert(old_id)
            || !request.ordered.contains(&new_id)
            || request.ordered.contains(&old_id)
            || new.kind != "column"
            || old.kind != "column"
            || new.parent != old.parent
            || new.manual
            || old.manual
            || new.target.is_some()
            || old.source.is_some()
        {
            return Err(stale());
        }
        let from = old
            .target
            .as_deref()
            .and_then(|s| s.strip_prefix(&q(&old.name)))
            .ok_or_else(stale)?;
        let to = new
            .source
            .as_deref()
            .and_then(|s| s.strip_prefix(&q(&new.name)))
            .ok_or_else(stale)?;
        if from != to {
            return Err(stale());
        }
        let sql = format!(
            "ALTER TABLE {}.{} RENAME COLUMN {} TO {}",
            q(schema),
            q(&new.parent),
            q(&old.name),
            q(&new.name)
        );
        result.changes[new_id].target = old.target.clone();
        result.changes[new_id].steps = vec![(32, sql)];
    }
    let mut seen = BTreeSet::new();
    let mut steps = Vec::new();
    for id in &request.ordered {
        let c = result.changes.get(*id).ok_or_else(stale)?;
        if c.manual
            || c.steps.is_empty()
            || c.requires.iter().any(|dep| !seen.contains(dep))
            || !seen.insert(*id)
        {
            return Err(stale());
        }
        steps.extend(c.steps.iter());
    }
    steps.sort_by_key(|(phase, _)| *phase);
    let sql: Vec<_> = steps.into_iter().map(|(_, sql)| sql.clone()).collect();
    if sql != request.preview {
        return Err(stale());
    }
    Ok(sql)
}

async fn apply(
    tx: &Transaction<'_>,
    left: &Snapshot,
    schema: &str,
    request: &Request,
    progress: &impl Fn(usize),
) -> Result<(), String> {
    tx.batch_execute("SET LOCAL lock_timeout='5s'")
        .await
        .map_err(postgres_error)?;
    let db = tx
        .query_one(
            "SELECT pg_catalog.current_database()::text,
                pg_catalog.pg_try_advisory_xact_lock(1935762281, pg_catalog.hashtext($1))",
            &[&schema],
        )
        .await
        .map_err(postgres_error)?;
    if db.get::<_, &str>(0) != request.database {
        return Err(tr(
            "Destination database name does not match.",
            "O nome do banco de destino não confere.",
        )
        .into());
    }
    if !db.get::<_, bool>(1) {
        return Err(tr(
            "Another synchronization is running.",
            "Outra sincronização está em andamento.",
        )
        .into());
    }
    let right = read_catalog(tx, schema).await?;
    let result = review(
        left,
        right,
        schema,
        request.ignore_indexes,
        request.ignore_constraints,
    );
    let steps = verified_steps(result, request, schema)?;
    tx.batch_execute("SET LOCAL statement_timeout=DEFAULT")
        .await
        .map_err(postgres_error)?;
    progress(0);
    for (i, sql) in steps.iter().enumerate() {
        // Extended query protocol accepts one statement per step.
        tx.execute(sql.as_str(), &[]).await.map_err(|e| {
            format!(
                "{} {}/{} · {}",
                tr("Statement", "Instrução"),
                i + 1,
                steps.len(),
                postgres_error(e)
            )
        })?;
        progress(i + 1);
    }
    Ok(())
}

async fn run(
    client: &mut Client,
    left: &Snapshot,
    schema: &str,
    request: &Request,
    progress: impl Fn(usize),
) -> Result<(), String> {
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await
        .map_err(postgres_error)?;
    if let Err(error) = apply(&tx, left, schema, request, &progress).await {
        return match tx.rollback().await {
            Ok(()) => Err(format!(
                "{} {error}",
                tr("Transaction rolled back.", "Transação revertida.")
            )),
            Err(_) => Err(format!(
                "{} {error}",
                tr(
                    "Rollback could not be confirmed. Compare again.",
                    "Não foi possível confirmar o rollback. Compare novamente."
                )
            )),
        };
    }
    tx.commit().await.map_err(|e| {
        format!(
            "{} {}",
            tr(
                "Commit could not be confirmed. Compare again before retrying.",
                "Não foi possível confirmar o commit. Compare novamente antes de tentar de novo."
            ),
            postgres_error(e)
        )
    })
}

#[tauri::command]
pub async fn synchronize_schema(
    source: Endpoint,
    target: Endpoint,
    request: Request,
    progress: Channel<usize>,
    session: tauri::State<'_, Session>,
) -> Result<(), String> {
    let a = source.scope.resolve(&session).await?;
    let b = target.scope.resolve(&session).await?;
    if std::sync::Arc::ptr_eq(&a, &b) && source.schema == target.schema {
        return Err(stale());
    }
    if b.policy.read_only {
        return Err(tr("Read-only destination.", "Destino somente leitura.").into());
    }
    let _permit = b
        .slots
        .clone()
        .map(|slots| {
            slots.try_acquire_owned().map_err(|_| {
                tr(
                    "Query session limit reached. Close an unused tab.",
                    "Limite de sessões de consulta atingido. Feche uma aba sem uso.",
                )
            })
        })
        .transpose()?;
    let left = snapshot(&mut a.open_editor().await?, &source.schema).await?;
    let mut client = b.open_editor().await?;
    run(&mut client, &left, &target.schema, &request, |n| {
        let _ = progress.send(n);
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(plan: &Comparison) -> Request {
        let ordered: Vec<usize> = plan
            .changes
            .iter()
            .enumerate()
            .filter(|(_, c)| !c.steps.is_empty())
            .map(|(i, _)| i)
            .collect();
        let mut steps: Vec<_> = ordered
            .iter()
            .flat_map(|&i| &plan.changes[i].steps)
            .collect();
        steps.sort_by_key(|s| s.0);
        Request {
            database: "postgres".into(),
            revision: plan.revision.clone(),
            ignore_indexes: false,
            ignore_constraints: false,
            preview: steps.into_iter().map(|s| s.1.clone()).collect(),
            ordered,
            renames: vec![],
        }
    }

    #[test]
    fn validates_selection_dependencies_and_preview() {
        let table = Object {
            kind: "table".into(),
            name: "a".into(),
            ..Default::default()
        };
        let view = Object {
            kind: "view".into(),
            name: "b".into(),
            refs: vec!["a".into()],
            def: "SELECT * FROM a".into(),
            ..Default::default()
        };
        let left = Snapshot::from([(table.key(), table), (view.key(), view)]);
        let plan = || review(&left, Snapshot::new(), "dest", false, false);
        let req = request(&plan());
        assert_eq!(verified_steps(plan(), &req, "dest").unwrap(), req.preview);
        let mut partial = request(&plan());
        partial.ordered.remove(0);
        partial.preview.remove(0);
        assert!(verified_steps(plan(), &partial, "dest").is_err());
        let mut changed = request(&plan());
        changed.preview[0] = "SELECT 1".into();
        assert!(verified_steps(plan(), &changed, "dest").is_err());
        let mut duplicate = request(&plan());
        duplicate.ordered.push(0);
        assert!(verified_steps(plan(), &duplicate, "dest").is_err());
    }

    #[test]
    fn reconstructs_only_matching_renames() {
        let column = |name: &str| Object {
            kind: "column".into(),
            parent: "table".into(),
            name: name.into(),
            def: "text".into(),
            ..Default::default()
        };
        let table = Object {
            kind: "table".into(),
            name: "table".into(),
            ..Default::default()
        };
        let snapshot =
            |col: Object| Snapshot::from([(table.key(), table.clone()), (col.key(), col)]);
        let plan = review(
            &snapshot(column("new")),
            snapshot(column("old")),
            "dest",
            false,
            false,
        );
        let mut req = request(&plan);
        req.ordered = vec![1];
        req.renames = vec![(1, 2)];
        req.preview = vec![r#"ALTER TABLE "dest"."table" RENAME COLUMN "old" TO "new""#.into()];
        assert_eq!(verified_steps(plan, &req, "dest").unwrap(), req.preview);
    }

    #[tokio::test]
    #[ignore = "requires an isolated PostgreSQL development database"]
    async fn atomic_migration() {
        let (mut client, conn) = tokio_postgres::connect(
            &std::env::var("SACI_COMPARE_TEST").unwrap(),
            tokio_postgres::NoTls,
        )
        .await
        .unwrap();
        tokio::spawn(conn);
        client
            .batch_execute(
                "CREATE SCHEMA sync_src; CREATE SCHEMA sync_dst;
          CREATE TABLE sync_src.a(id int); CREATE TABLE sync_src.b(id int NOT NULL);
          CREATE TABLE sync_dst.b(id int); INSERT INTO sync_dst.b VALUES(NULL)",
            )
            .await
            .unwrap();
        let src = snapshot(&mut client, "sync_src").await.unwrap();
        let dst = snapshot(&mut client, "sync_dst").await.unwrap();
        let plan = review(&src, dst.clone(), "sync_dst", false, false);
        let mut req = request(&plan);
        req.database = client
            .query_one("SELECT current_database()::text", &[])
            .await
            .unwrap()
            .get(0);
        let count = std::cell::Cell::new(0);
        let err = run(&mut client, &src, "sync_dst", &req, |n| count.set(n))
            .await
            .unwrap_err();
        assert!(err.contains("2/2"), "{err}");
        assert_eq!(count.get(), 1);
        assert_eq!(snapshot(&mut client, "sync_dst").await.unwrap(), dst);
        client
            .batch_execute("ALTER TABLE sync_dst.b ADD COLUMN extra text")
            .await
            .unwrap();
        assert!(run(&mut client, &src, "sync_dst", &req, |_| panic!())
            .await
            .unwrap_err()
            .contains(&stale()));
        client
            .batch_execute("ALTER TABLE sync_dst.b DROP COLUMN extra; DELETE FROM sync_dst.b")
            .await
            .unwrap();
        run(&mut client, &src, "sync_dst", &req, |n| count.set(n))
            .await
            .unwrap();
        assert_eq!(count.get(), 2);
        assert_eq!(snapshot(&mut client, "sync_dst").await.unwrap(), src);
        client
            .batch_execute("DROP SCHEMA sync_src CASCADE; DROP SCHEMA sync_dst CASCADE")
            .await
            .unwrap();
    }
}
