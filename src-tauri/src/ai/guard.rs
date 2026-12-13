use crate::i18n::tr;
use sqlparser::{
    ast::{Expr, Query, SetExpr, Statement, TableFactor, Visit, Visitor},
    dialect::PostgreSqlDialect,
    parser::Parser,
};
use std::ops::ControlFlow;

struct Guard;
fn allowed(ok: bool) -> ControlFlow<()> {
    if ok {
        ControlFlow::Continue(())
    } else {
        ControlFlow::Break(())
    }
}
fn select(body: &SetExpr) -> bool {
    match body {
        SetExpr::Select(s) => s.into.is_none(),
        SetExpr::SetOperation { left, right, .. } => select(left) && select(right),
        SetExpr::Query(_) => true,
        _ => false,
    }
}
impl Visitor for Guard {
    type Break = ();
    fn pre_visit_statement(&mut self, s: &Statement) -> ControlFlow<()> {
        allowed(matches!(s, Statement::Query(_)))
    }
    fn pre_visit_query(&mut self, q: &Query) -> ControlFlow<()> {
        allowed(q.locks.is_empty() && select(&q.body))
    }
    fn pre_visit_table_factor(&mut self, t: &TableFactor) -> ControlFlow<()> {
        allowed(match t {
            TableFactor::Table {
                args: None,
                name,
                sample: None,
                ..
            } => {
                let schema = name.0[0].to_string().trim_matches('"').to_lowercase();
                !schema.starts_with("pg_") && schema != "information_schema"
            }
            TableFactor::Derived { .. } | TableFactor::NestedJoin { .. } => true,
            _ => false,
        })
    }
    fn pre_visit_expr(&mut self, e: &Expr) -> ControlFlow<()> {
        match e {
            Expr::Function(f) => {
                let name = f.name.to_string().to_ascii_lowercase();
                let name = name.strip_prefix("pg_catalog.").unwrap_or(&name);
                allowed("count sum avg min max round abs trunc ceil floor coalesce nullif greatest least now current_date current_timestamp date_trunc date_part age to_char to_date lower upper length concat concat_ws trim substring replace row_number rank dense_rank lag lead first_value last_value ntile percentile_cont percentile_disc stddev variance bool_and bool_or string_agg array_agg json_agg jsonb_agg json_build_object jsonb_build_object".split_whitespace().any(|n|n==name))
            }
            Expr::Cast { data_type, .. } | Expr::TypedString { data_type, .. } => {
                let typ = data_type.to_string().to_ascii_lowercase();
                allowed(matches!(
                    typ.as_str(),
                    "date"
                        | "timestamp"
                        | "timestamptz"
                        | "time"
                        | "interval"
                        | "integer"
                        | "int"
                        | "bigint"
                        | "numeric"
                        | "decimal"
                        | "text"
                        | "varchar"
                        | "double precision"
                        | "float"
                        | "boolean"
                        | "json"
                        | "jsonb"
                        | "uuid"
                ))
            }
            Expr::BinaryOp { op, .. } => {
                allowed(!op.to_string().to_ascii_uppercase().contains("OPERATOR"))
            }
            _ => ControlFlow::Continue(()),
        }
    }
}

pub fn bounded(sql: &str, rows: usize) -> Result<String, String> {
    let error = tr(
        "Only one read-only SELECT using supported functions is allowed.",
        "Use um único SELECT de leitura com funções permitidas.",
    );
    if sql.len() > 32_768 {
        return Err(error.into());
    }
    let statements = Parser::parse_sql(&PostgreSqlDialect {}, sql).map_err(|_| error)?;
    if statements.len() != 1 || statements.visit(&mut Guard).is_break() {
        return Err(error.into());
    }
    Ok(format!(
        "SELECT * FROM (\n{}\n) AS saci_ai LIMIT {}",
        sql.trim().trim_end_matches(';'),
        rows + 1
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unsafe() {
        for sql in [
            "delete from x",
            "select 1; select 2",
            "select pg_sleep(10)",
            "select public.send()",
            "select * from pg_terminate_backend(1)",
            "select * from x for update",
            "select * into y from x",
            "with x as (delete from t returning *) select * from x",
            "select * from pg_catalog.pg_authid",
            "select 1 union select pg_advisory_lock(2)",
            "select 'x'::public.custom",
        ] {
            assert!(bounded(sql, 1).is_err(), "{sql}");
        }
    }
    #[test]
    fn accepts_reports() {
        for sql in [
            "select count(*) from public.clientes;",
            "with x as (select * from public.t) select sum(a) from x",
            "select date_trunc('month', data), sum(total) from public.vendas where data >= now() - interval '30 days' group by 1",
            "select c.estado, count(*) from public.clientes as c group by c.estado order by count(*) desc"
        ] {
            assert!(bounded(sql, 10).unwrap().ends_with("LIMIT 11"));
        }
    }
}
