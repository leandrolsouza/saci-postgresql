use crate::i18n::tr;
use serde::{Deserialize, Serialize};
use sqlparser::{
    ast::{ObjectType, Statement, Visit, Visitor},
    dialect::PostgreSqlDialect,
    parser::Parser,
};
use std::ops::ControlFlow;

#[derive(Default, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Environment {
    #[default]
    Unspecified,
    Development,
    Staging,
    Production,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct Policy {
    pub environment: Environment,
    pub read_only: bool,
    pub private: bool,
    pub retention_days: Option<u16>,
    pub max_sessions: u16,
    pub timeout_seconds: u32,
    pub idle_minutes: u16,
    pub confirm_changes: bool,
    pub require_name: bool,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            environment: Environment::Unspecified,
            read_only: false,
            private: false,
            retention_days: None,
            max_sessions: 0,
            timeout_seconds: 0,
            idle_minutes: 0,
            confirm_changes: true,
            require_name: false,
        }
    }
}

struct Inspector {
    production: bool,
    risks: Vec<String>,
    writable: bool,
}
impl Visitor for Inspector {
    type Break = ();
    fn pre_visit_statement(&mut self, s: &Statement) -> ControlFlow<()> {
        use Statement::*;
        self.writable |= !matches!(
            s,
            Query(_) | ShowVariable { .. } | Commit { .. } | Rollback { .. }
        );
        let risk = match s {
            Update {
                selection: None, ..
            } => Some("UPDATE"),
            Delete(d) if d.selection.is_none() => Some("DELETE"),
            Truncate { .. } => Some("TRUNCATE"),
            Drop {
                object_type: ObjectType::Table,
                ..
            } => Some("DROP TABLE"),
            Drop {
                object_type: ObjectType::Database,
                ..
            } => Some("DROP DATABASE"),
            Query(_)
            | Update { .. }
            | Delete(_)
            | Insert(_)
            | StartTransaction { .. }
            | Commit { .. }
            | Rollback { .. }
            | ShowVariable { .. } => None,
            _ if self.production => Some(tr(
                "Structural or advanced command",
                "Comando estrutural ou avançado",
            )),
            _ => None,
        };
        if let Some(r) = risk {
            self.risks.push(r.to_owned());
        }
        ControlFlow::Continue(())
    }
    fn pre_visit_query(&mut self, q: &sqlparser::ast::Query) -> ControlFlow<()> {
        if q.body.as_select().is_some_and(|s| s.into.is_some()) {
            self.writable = true;
            if self.production {
                self.risks.push("SELECT INTO".into());
            }
        }
        ControlFlow::Continue(())
    }
}

impl Policy {
    pub fn validate(&self) -> Result<(), String> {
        if self.retention_days.is_some_and(|v| v > 365) || self.timeout_seconds > 86400 {
            return Err(tr(
                "Invalid connection limits.",
                "Limites de conexão inválidos.",
            )
            .into());
        }
        Ok(())
    }
    pub fn inspect(&self, sql: &str) -> Result<Vec<String>, String> {
        let mut inspector = Inspector {
            production: self.environment == Environment::Production,
            risks: vec![],
            writable: false,
        };
        match Parser::parse_sql(&PostgreSqlDialect {}, sql) {
            Ok(statements) => {
                let _ = statements.visit(&mut inspector);
            }
            Err(_) => {
                inspector.writable = true;
                inspector
                    .risks
                    .push(tr("Unrecognized SQL", "SQL não reconhecido").into());
            }
        }
        if self.read_only && inspector.writable {
            return Err(tr(
                "Read-only connection. Only recognized read queries are allowed.",
                "Conexão somente leitura. Apenas consultas de leitura reconhecidas são permitidas.",
            )
            .into());
        }
        if !self.confirm_changes && !self.require_name {
            inspector.risks.clear();
        }
        Ok(inspector.risks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn script_and_quoted_text() {
        let p = Policy::default();
        assert_eq!(p.inspect("select 'DROP TABLE a;'; /* WHERE */ update a set b=1; delete from c; truncate d; drop table e; drop database f").unwrap(),["UPDATE","DELETE","TRUNCATE","DROP TABLE","DROP DATABASE"]);
        assert!(p
            .inspect("update a set b=2 where id=1; delete from a where id=1")
            .unwrap()
            .is_empty());
    }
    #[test]
    fn confirmations_are_configurable() {
        let mut p = Policy {
            confirm_changes: false,
            ..Default::default()
        };
        assert!(p.inspect("DELETE FROM t").unwrap().is_empty());
        p.require_name = true;
        assert_eq!(p.inspect("DELETE FROM t").unwrap(), ["DELETE"]);
        assert!(!p.inspect("unknown command").unwrap().is_empty());
    }
    #[test]
    fn production_and_private_reads() {
        let mut p = Policy {
            environment: Environment::Production,
            ..Default::default()
        };
        assert!(!p.inspect("alter table a add b int").unwrap().is_empty());
        assert!(!p
            .inspect("with d as (delete from a returning *) select * from d")
            .unwrap()
            .is_empty());
        p.read_only = true;
        assert!(p.inspect("select 1; set transaction read write").is_err());
        assert!(p.inspect("select 1").is_ok());
        assert!(p
            .inspect("with d as (delete from a returning *) select * from d")
            .is_err());
    }
}
