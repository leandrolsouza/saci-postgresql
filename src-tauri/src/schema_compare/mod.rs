use crate::{
    catalog::{quote_identifier as q, CatalogScope},
    database::{postgres_error, Session},
    i18n::tr,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tokio_postgres::Client;

pub mod files;
pub mod sync;

#[derive(Deserialize)]
pub struct Endpoint {
    scope: CatalogScope,
    schema: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Object {
    kind: String,
    parent: String,
    name: String,
    def: String,
    expr: Option<String>,
    primary_key: Option<String>,
    required: bool,
    manual: bool,
    refs: Vec<String>,
}
type Key = (String, String, String);
type Snapshot = BTreeMap<Key, Object>;

impl Object {
    fn key(&self) -> Key {
        (self.parent.clone(), self.kind.clone(), self.name.clone())
    }
    fn identity(&self) -> bool {
        self.expr
            .as_deref()
            .is_some_and(|v| v.starts_with("GENERATED "))
    }
    fn definition(&self) -> String {
        let name = q(&self.name);
        match self.kind.as_str() {
            "column" => format!(
                "{name} {}{}{}",
                self.def,
                self.expr
                    .as_ref()
                    .map(|e| if self.identity() {
                        format!(" {e}")
                    } else {
                        format!(" DEFAULT {e}")
                    })
                    .unwrap_or_default(),
                if self.required { " NOT NULL" } else { "" }
            ),
            "table" => format!("CREATE TABLE {name} (\n  {}\n)", self.def),
            "view" => format!("CREATE VIEW {name} AS\n{}", self.def.trim_end_matches(';')),
            "sequence" => format!("CREATE SEQUENCE {name} {}", self.def),
            "ownership" => format!(
                "ALTER SEQUENCE {name} OWNED BY {}.{}",
                q(&self.parent),
                self.def
            ),
            "index" => self.index_sql(&q(&self.parent)),
            _ => format!("CONSTRAINT {name} {}", self.def),
        }
    }
    fn index_sql(&self, table: &str) -> String {
        format!(
            "CREATE {}INDEX {} ON {table} {}",
            if self.required { "UNIQUE " } else { "" },
            q(&self.name),
            self.def
        )
    }
}

async fn snapshot(client: &mut Client, schema: &str) -> Result<Snapshot, String> {
    let tx = client
        .build_transaction()
        .read_only(true)
        .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
        .start()
        .await
        .map_err(postgres_error)?;
    let result = read_catalog(&tx, schema).await?;
    tx.commit().await.map_err(postgres_error)?;
    Ok(result)
}

async fn read_catalog(
    tx: &tokio_postgres::Transaction<'_>,
    schema: &str,
) -> Result<Snapshot, String> {
    tx.batch_execute("SET LOCAL search_path=pg_catalog; SET LOCAL standard_conforming_strings=on")
        .await
        .map_err(postgres_error)?;
    tx.query_one(
        "SELECT set_config('statement_timeout', least(NULLIF(setting::bigint,0),15000)::text,true)
        FROM pg_settings WHERE name='statement_timeout'",
        &[],
    )
    .await
    .map_err(postgres_error)?;
    let namespace = tx.query_opt(
        "SELECT set_config('search_path','pg_catalog, ' || quote_ident(nspname) || ', pg_temp',true)
         FROM pg_namespace WHERE nspname=$1 AND has_schema_privilege(oid,'USAGE')",
        &[&schema],
    ).await.map_err(postgres_error)?;
    if schema.starts_with("pg_") || schema == "information_schema" || namespace.is_none() {
        return Err(tr("Schema unavailable.", "Schema indisponível.").into());
    }
    let rows = tx
        .query(include_str!("snapshot.sql"), &[&schema])
        .await
        .map_err(postgres_error)?;
    let mut map = Snapshot::new();
    for r in rows {
        let o = Object {
            kind: r.get(0),
            parent: r.get(1),
            name: r.get(2),
            def: r.get(3),
            expr: r.get(4),
            required: r.get(5),
            manual: r.get(6),
            refs: r.get(7),
            primary_key: r.get(9),
        };
        if o.kind == "column" {
            if let Some(table) = map.get_mut(&(String::new(), "table".into(), o.parent.clone())) {
                if !table.def.is_empty() {
                    table.def.push_str(",\n  ")
                }
                table.def.push_str(&o.definition());
                table.refs.extend(o.refs.clone());
                table.manual |= o.manual;
            }
        }
        map.insert(o.key(), o);
    }
    Ok(map)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    kind: String,
    parent: String,
    name: String,
    source: Option<String>,
    target: Option<String>,
    risk: u8,
    steps: Vec<(u8, String)>,
    requires: Vec<usize>,
    refs: Vec<String>,
    manual: bool,
}
#[derive(Serialize)]
pub struct Comparison {
    prefix: String,
    changes: Vec<Change>,
    revision: String,
}

#[tauri::command]
pub async fn compare_schemas(
    source: files::Input,
    target: files::Input,
    ignore_indexes: bool,
    ignore_constraints: bool,
    session: tauri::State<'_, Session>,
) -> Result<Comparison, String> {
    let live = matches!(
        (&source, &target),
        (files::Input::Live(_), files::Input::Live(_))
    );
    if let (files::Input::Live(a), files::Input::Live(b)) = (&source, &target) {
        if a.scope.connection_id == b.scope.connection_id && a.schema == b.schema {
            return Err(tr("Choose different schemas.", "Escolha schemas diferentes.").into());
        }
    }
    let (_, left) = source.read(&session).await?;
    let (schema, right) = target.read(&session).await?;
    let mut result = review(&left, right, &schema, ignore_indexes, ignore_constraints);
    if !live {
        result.revision.clear();
    }
    Ok(result)
}

fn review(
    left: &Snapshot,
    mut right: Snapshot,
    schema: &str,
    indexes: bool,
    constraints: bool,
) -> Comparison {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hash = DefaultHasher::new();
    (left, &right, schema, indexes, constraints).hash(&mut hash);
    match_names(left, &mut right, indexes, constraints);
    let mut result = compare(left, &right, schema);
    result.revision = format!("{:016x}", hash.finish());
    result
}

// Pair only unambiguous structural matches. Never rename an object in the database.
fn match_names(left: &Snapshot, right: &mut Snapshot, indexes: bool, constraints: bool) {
    if !indexes && !constraints {
        return;
    }
    let mut unmatched = BTreeMap::<_, Vec<Key>>::new();
    for (k, o) in right.iter() {
        if !left.contains_key(k) {
            unmatched
                .entry((o.parent.clone(), o.kind.clone(), o.def.clone(), o.required))
                .or_default()
                .push(k.clone());
        }
    }
    for (k, o) in left {
        let enabled = match o.kind.as_str() {
            "index" => indexes,
            "foreignKey" | "primaryKey" | "check" | "unique" => constraints,
            _ => false,
        };
        if enabled && !right.contains_key(k) {
            if let Some(old) = unmatched
                .get_mut(&(o.parent.clone(), o.kind.clone(), o.def.clone(), o.required))
                .and_then(Vec::pop)
            {
                let mut matched = right.remove(&old).unwrap();
                matched.name = o.name.clone();
                right.insert(k.clone(), matched);
            }
        }
    }
}

fn plan(a: Option<&Object>, b: Option<&Object>, schema: &str) -> Change {
    let o = a.or(b).unwrap();
    let name = q(&o.name);
    let full = format!("{}.{name}", q(schema));
    let table = format!("ALTER TABLE {}.{}", q(schema), q(&o.parent));
    let mut c = Change {
        kind: o.kind.clone(),
        parent: o.parent.clone(),
        name: o.name.clone(),
        source: a.map(Object::definition),
        target: b.map(Object::definition),
        risk: 0,
        steps: vec![],
        requires: vec![],
        refs: o.refs.clone(),
        manual: a.into_iter().chain(b).any(|x| x.manual),
    };
    if a == b {
        return c;
    }
    if a.is_none() {
        c.risk = 3
    }
    let steps = &mut c.steps;
    match o.kind.as_str() {
        "table" => match (a, b) {
            (Some(_), None) => steps.push((30, format!("CREATE TABLE {full} (\n  {}\n)", o.def))),
            (None, _) => steps.push((90, format!("DROP TABLE {full}"))),
            _ => {}
        },
        "column" => {
            let alter = format!("{table} ALTER COLUMN {name}");
            match (a, b) {
                (Some(x), Some(y)) => {
                    c.risk = 1;
                    c.manual |= x.identity() || y.identity();
                    if y.expr.is_some() && (x.expr != y.expr || x.def != y.def) {
                        steps.push((40, format!("{alter} DROP DEFAULT")))
                    }
                    if x.def != y.def {
                        c.risk = if widening(&x.def, &y.def) { 1 } else { 3 };
                        steps.push((41, format!("{alter} TYPE {}", x.def)))
                    }
                    if let Some(e) = &x.expr {
                        if x.expr != y.expr || x.def != y.def {
                            steps.push((42, format!("{alter} SET DEFAULT {e}")))
                        }
                    }
                    if x.required != y.required {
                        if x.required {
                            c.risk = c.risk.max(2)
                        }
                        steps.push((
                            43,
                            format!(
                                "{alter} {} NOT NULL",
                                if x.required { "SET" } else { "DROP" }
                            ),
                        ))
                    }
                }
                (Some(x), None) => {
                    if x.required {
                        c.risk = 2
                    } else if x.expr.is_some() {
                        c.risk = 1
                    }
                    steps.push((35, format!("{table} ADD COLUMN {}", x.definition())))
                }
                _ => steps.push((85, format!("{table} DROP COLUMN {name}"))),
            }
        }
        "ownership" => {
            if a.is_some() {
                steps.push((
                    45,
                    format!(
                        "ALTER SEQUENCE {full} OWNED BY {}.{}.{}",
                        q(schema),
                        q(&o.parent),
                        o.def
                    ),
                ));
            } else {
                steps.push((12, format!("ALTER SEQUENCE {full} OWNED BY NONE")));
            }
        }
        "sequence" => {
            if a.is_some() {
                if b.is_some() {
                    c.risk = 2
                }
                steps.push((
                    25,
                    format!(
                        "{} SEQUENCE {full} {}",
                        if b.is_some() { "ALTER" } else { "CREATE" },
                        o.def
                    ),
                ))
            } else {
                steps.push((95, format!("DROP SEQUENCE IF EXISTS {full}")))
            }
        }
        "view" => {
            if a.is_some() {
                c.risk = if b.is_some() { 2 } else { 1 };
                steps.push((
                    75,
                    format!(
                        "CREATE OR REPLACE VIEW {full} AS\n{}",
                        o.def.trim_end_matches(';')
                    ),
                ))
            } else {
                steps.push((5, format!("DROP VIEW {full}")))
            }
        }
        "index" => {
            if b.is_some() {
                steps.push((15, format!("DROP INDEX {full}")))
            }
            if a.is_some() {
                c.risk = if b.is_some() { 2 } else { 1 };
                steps.push((55, o.index_sql(&format!("{}.{}", q(schema), q(&o.parent)))))
            }
        }
        _ => {
            let fk = o.kind == "foreignKey";
            if b.is_some() {
                steps.push((
                    if fk { 10 } else { 16 },
                    format!("{table} DROP CONSTRAINT {name}"),
                ))
            }
            if a.is_some() {
                c.risk = if b.is_some() { 2 } else { 1 };
                steps.push((
                    if fk { 65 } else { 50 },
                    format!("{table} ADD {}", o.definition()),
                ))
            }
        }
    }
    c
}

fn widening(new: &str, old: &str) -> bool {
    let size = |s: &str| {
        s.strip_prefix("character varying(")?
            .strip_suffix(')')?
            .parse::<u32>()
            .ok()
    };
    matches!((size(new),size(old)),(Some(a),Some(b)) if a>b)
        || matches!(
            (old, new),
            ("smallint", "integer" | "bigint") | ("integer", "bigint")
        )
}

fn compare(left: &Snapshot, right: &Snapshot, schema: &str) -> Comparison {
    let mut changes = Vec::new();
    let keys: BTreeSet<_> = left.keys().chain(right.keys()).collect();
    for key in keys {
        let (parent, kind, _) = key;
        let a = left.get(key);
        let b = right.get(key);
        let table = (String::new(), "table".into(), parent.clone());
        // A whole table includes its columns. Constraints and indexes follow in later phases.
        if !parent.is_empty()
            && ((!left.contains_key(&table) && right.contains_key(&table))
                || (kind == "column" && !right.contains_key(&table)))
        {
            continue;
        }
        let mut c = plan(a, b, schema);
        // A replacement of another relation kind cannot safely precede its DROP.
        if parent.is_empty()
            && a.is_some()
            && b.is_none()
            && ["table", "sequence", "view"]
                .iter()
                .any(|k| right.contains_key(&(String::new(), k.to_string(), c.name.clone())))
        {
            c.manual = true;
        }
        if kind == "table" && a.is_some() && b.is_some() {
            // Existing tables are represented by their individual column changes.
            if c.source != c.target {
                continue;
            }
        }
        if c.manual {
            c.steps.clear()
        }
        changes.push(c);
    }
    let mut relations = BTreeMap::new();
    let mut columns: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut keys_by_table: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    let mut removed_constraints = BTreeMap::new();
    let mut removed_primary = BTreeMap::new();
    let mut changed_primary = BTreeMap::new();
    for (i, c) in changes.iter().enumerate() {
        if c.kind == "primaryKey" && c.target.is_some() && c.target != c.source {
            changed_primary.insert((&c.parent, &c.name), i);
        }
        if c.parent.is_empty() {
            relations.insert((c.name.clone(), c.source.is_some()), i);
        }
        if c.source != c.target
            && c.source.is_some()
            && matches!(c.kind.as_str(), "unique" | "primaryKey" | "index")
        {
            keys_by_table.entry(&c.parent).or_default().push(i);
        }
        if c.source.is_none()
            && matches!(
                c.kind.as_str(),
                "unique" | "primaryKey" | "check" | "foreignKey"
            )
        {
            removed_constraints.insert((&c.parent, &c.name), i);
            if c.kind == "primaryKey" {
                removed_primary.insert(&c.parent, i);
            }
        }
        if c.kind == "column" && c.source.is_some() && c.source != c.target {
            columns.entry(c.parent.clone()).or_default().push(i)
        }
    }
    let mut edges = vec![];
    for (i, c) in changes.iter().enumerate() {
        if c.source == c.target {
            continue;
        }
        if c.kind == "column" {
            let key = (c.parent.clone(), c.kind.clone(), c.name.clone());
            if left.get(&key).is_none_or(|col| !col.required) {
                if let Some(pk) = right.get(&key).and_then(|col| col.primary_key.as_ref()) {
                    if let Some(&j) = changed_primary.get(&(&c.parent, pk)) {
                        edges.push((i, j));
                    }
                }
            }
        }
        for name in c
            .refs
            .iter()
            .chain((!c.parent.is_empty()).then_some(&c.parent))
        {
            if let Some(&j) = relations.get(&(name.clone(), c.source.is_some())) {
                if changes[j].source != changes[j].target {
                    if c.source.is_some() {
                        edges.push((i, j))
                    } else {
                        edges.push((j, i))
                    }
                }
            }
            if c.source.is_some() && !matches!(c.kind.as_str(), "column" | "table") {
                for &j in columns.get(name).into_iter().flatten() {
                    // A replacement key drops first and only needs columns still in the new key.
                    if c.kind == "primaryKey"
                        && left
                            .get(&(c.parent.clone(), "column".into(), changes[j].name.clone()))
                            .is_some_and(|col| col.primary_key.as_ref() != Some(&c.name))
                    {
                        continue;
                    }
                    edges.push((i, j))
                }
            }
        }
        if c.kind == "foreignKey" && c.source.is_some() {
            for table in &c.refs {
                for &j in keys_by_table.get(table.as_str()).into_iter().flatten() {
                    edges.push((i, j))
                }
            }
        }
        if c.target.is_none()
            && matches!(
                c.kind.as_str(),
                "primaryKey" | "unique" | "foreignKey" | "check"
            )
        {
            if let Some(&j) = removed_constraints.get(&(&c.parent, &c.name)) {
                edges.push((i, j))
            }
            if c.kind == "primaryKey" {
                if let Some(&j) = removed_primary.get(&c.parent) {
                    edges.push((i, j))
                }
            }
        }
    }
    // Release outgoing foreign keys before dropping tables or their referenced keys.
    let mut release = Vec::new();
    for fk in right.values().filter(|o| o.kind == "foreignKey") {
        let owner = relations.get(&(fk.parent.clone(), false)).copied();
        if let Some(i) = owner {
            release.push((
                i,
                format!(
                    "ALTER TABLE {}.{} DROP CONSTRAINT {}",
                    q(schema),
                    q(&fk.parent),
                    q(&fk.name)
                ),
            ));
        }
        let drop = owner.or_else(|| removed_constraints.get(&(&fk.parent, &fk.name)).copied());
        if let Some(i) = drop {
            for table in &fk.refs {
                if let Some(&pk) = removed_primary.get(table) {
                    edges.push((pk, i))
                }
                if let Some(&referenced) = relations.get(&(table.clone(), false)) {
                    if i != referenced {
                        edges.push((referenced, i))
                    }
                }
            }
        }
    }
    for (i, sql) in release {
        if !changes[i].manual {
            changes[i].steps.push((10, sql))
        }
    }
    for (i, j) in edges {
        if i != j && !changes[i].requires.contains(&j) {
            changes[i].requires.push(j)
        }
    }
    let prefix = format!(
        "BEGIN;\nSET LOCAL standard_conforming_strings = on;\nSET LOCAL search_path = pg_catalog, {}, pg_temp;",
        q(schema)
    );
    Comparison {
        prefix,
        changes,
        revision: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn column_plan() {
        let mut x = Object {
            kind: "column".into(),
            parent: "Order".into(),
            name: "a\"b".into(),
            def: "character varying(20)".into(),
            ..Default::default()
        };
        let y = x.clone();
        x.def = "character varying(40)".into();
        x.expr = Some("'abc'".into());
        let p = plan(Some(&x), Some(&y), "new");
        assert_eq!(p.risk, 1);
        assert_eq!(
            p.steps[0].1,
            "ALTER TABLE \"new\".\"Order\" ALTER COLUMN \"a\"\"b\" TYPE character varying(40)"
        );
        assert_eq!(p.steps.len(), 2);
        assert_eq!(plan(Some(&y), Some(&x), "new").risk, 3);
        assert_eq!(plan(None, Some(&x), "new").risk, 3);
    }
    #[test]
    fn ignore_names_preserves_different_definitions() {
        let mut x = Object {
            kind: "index".into(),
            parent: "t".into(),
            name: "one".into(),
            def: "USING btree (id)".into(),
            ..Default::default()
        };
        let left = Snapshot::from([(x.key(), x.clone())]);
        x.name = "two".into();
        let mut right = Snapshot::from([(x.key(), x.clone())]);
        match_names(&left, &mut right, false, true);
        assert_ne!(left, right);
        match_names(&left, &mut right, true, false);
        assert_eq!(left, right);
        x.required = true;
        let mut unique = Snapshot::from([(x.key(), x)]);
        match_names(&left, &mut unique, true, false);
        assert_ne!(left, unique);
    }

    #[test]
    fn orders_dependent_views_in_both_directions() {
        let view = |name: &str, refs: Vec<String>| Object {
            kind: "view".into(),
            name: name.into(),
            refs,
            ..Default::default()
        };
        let a = view("a", vec!["b".into()]);
        let b = view("b", vec![]);
        let full = Snapshot::from([(a.key(), a), (b.key(), b)]);
        let empty = Snapshot::new();
        assert_eq!(compare(&full, &empty, "s").changes[0].requires, vec![1]);
        assert_eq!(compare(&empty, &full, "s").changes[1].requires, vec![0]);
    }

    #[tokio::test]
    #[ignore = "requires an isolated PostgreSQL development database"]
    async fn round_trip() {
        let (mut client, connection) = tokio_postgres::connect(
            &std::env::var("SACI_COMPARE_TEST").unwrap(),
            tokio_postgres::NoTls,
        )
        .await
        .unwrap();
        tokio::spawn(connection);
        client.batch_execute("CREATE SCHEMA origin; CREATE SCHEMA dest;
 CREATE SEQUENCE origin.seq;
 CREATE TABLE origin.a(id integer PRIMARY KEY, label varchar(50) NOT NULL DEFAULT 'abc', amount integer CHECK(amount>0));
 CREATE TABLE dest.a(id int, label varchar(20), old text);
 CREATE TABLE origin.b(id int DEFAULT nextval('origin.seq'), a_id integer REFERENCES origin.a(id), UNIQUE(id));
 CREATE INDEX ix ON origin.b(a_id);
 CREATE TABLE origin.serials(id serial PRIMARY KEY);
 CREATE UNIQUE INDEX \"odd ix\" ON origin.serials((id + 1)) WHERE id>0;
 CREATE VIEW origin.v AS SELECT * FROM origin.b;").await.unwrap();
        let left = snapshot(&mut client, "origin").await.unwrap();
        let right = snapshot(&mut client, "dest").await.unwrap();
        let reverse = compare(&right, &left, "origin");
        let id = reverse
            .changes
            .iter()
            .find(|c| c.parent == "a" && c.name == "id")
            .unwrap();
        assert!(id
            .requires
            .iter()
            .any(|&i| reverse.changes[i].name == "a_pkey"));
        for (expected, p) in [
            (&left, compare(&left, &right, "dest")),
            (&right, compare(&right, &left, "dest")),
        ] {
            let mut steps: Vec<_> = p.changes.iter().flat_map(|c| &c.steps).collect();
            steps.sort_by_key(|s| s.0);
            let mut sql = p.prefix;
            for (_, s) in steps {
                sql.push_str(&format!("\n{s};"))
            }
            client.batch_execute(&(sql + "COMMIT;")).await.unwrap();
            let after = snapshot(&mut client, "dest").await.unwrap();
            for c in compare(expected, &after, "dest").changes {
                assert_eq!(c.source, c.target, "{c:?}")
            }
        }
        client
            .batch_execute("DROP SCHEMA origin CASCADE; DROP SCHEMA dest CASCADE")
            .await
            .unwrap();
    }
}
