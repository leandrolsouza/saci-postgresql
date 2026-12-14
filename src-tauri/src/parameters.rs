use bytes::BytesMut;
use serde::Deserialize;
use std::error::Error;
use tokio_postgres::{
    types::{Format, IsNull, ToSql, Type},
    Client, RowStream,
};

#[derive(Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Auto,
    Text,
    Number,
    Date,
    Boolean,
}

#[derive(Deserialize)]
pub struct Parameter {
    kind: Kind,
    value: Option<String>,
}

impl Parameter {
    pub fn ty(&self) -> Type {
        match self.kind {
            Kind::Auto => Type::UNKNOWN,
            Kind::Text => Type::TEXT,
            Kind::Number => Type::NUMERIC,
            Kind::Date => Type::DATE,
            Kind::Boolean => Type::BOOL,
        }
    }
}

impl std::fmt::Debug for Parameter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.kind.fmt(f)
    }
}

// Let PostgreSQL parse the wire value, including inferred types such as UUID and bigint.
impl ToSql for Parameter {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, Box<dyn Error + Send + Sync>> {
        match &self.value {
            Some(value) => {
                out.extend_from_slice(value.as_bytes());
                Ok(IsNull::No)
            }
            None => Ok(IsNull::Yes),
        }
    }
    fn accepts(_: &Type) -> bool {
        true
    }
    fn encode_format(&self, _: &Type) -> Format {
        Format::Text
    }
    tokio_postgres::types::to_sql_checked!();
}

pub async fn query(
    client: &Client,
    sql: &str,
    parameters: &[Parameter],
) -> Result<(Vec<String>, RowStream), tokio_postgres::Error> {
    let types: Vec<_> = parameters.iter().map(Parameter::ty).collect();
    let statement = client.prepare_typed(sql, &types).await?;
    let names: Vec<_> = statement
        .columns()
        .iter()
        .map(|c| c.name().to_owned())
        .collect();
    // Extended queries return binary cells. Project by ordinal so duplicate labels,
    // arbitrary PostgreSQL types and NULLs work with the same text grid and CSV.
    // Preparing describes the result without executing the user's statement.
    let statement = if names.is_empty() {
        statement
    } else {
        let aliases: Vec<_> = (0..names.len()).map(|i| format!("c{i}")).collect();
        let fields = aliases
            .iter()
            .map(|c| format!("{c}::pg_catalog.text"))
            .collect::<Vec<_>>()
            .join(",");
        let source = sql.trim_end().trim_end_matches(';');
        let wrapped = format!(
            "WITH saci_result({}) AS (\n{source}\n) SELECT {fields} FROM saci_result",
            aliases.join(",")
        );
        client.prepare_typed(&wrapped, &types).await?
    };
    let stream = client.query_raw(&statement, parameters.iter()).await?;
    Ok((names, stream))
}
