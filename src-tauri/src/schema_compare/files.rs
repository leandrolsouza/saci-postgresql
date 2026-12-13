use super::*;
use crate::{storage, tools::choose};
use std::{
    io::{Read, Write},
    path::Path,
};
use tauri::WebviewWindow;

const MAX_BYTES: u64 = 32 * 1024 * 1024;
const VERSION: u16 = 1;

// Keep the file stable across exports. It contains no connection settings, OIDs or row data.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Document {
    version: u16,
    schema: String,
    objects: Vec<Object>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Input {
    Live(Endpoint),
    File { snapshot: Document },
}

impl Input {
    pub(super) async fn read(self, session: &Session) -> Result<(String, Snapshot), String> {
        match self {
            Self::Live(endpoint) => {
                let catalog = endpoint.scope.resolve(session).await?;
                let data = snapshot(&mut catalog.open_editor().await?, &endpoint.schema).await?;
                Ok((endpoint.schema, data))
            }
            Self::File { snapshot } => snapshot.into_catalog(),
        }
    }
}

fn invalid() -> String {
    tr("Invalid schema snapshot.", "Snapshot de schema inválido.").into()
}

fn size_error() -> String {
    tr(
        "Schema snapshots are limited to 32 MiB.",
        "O limite de tamanho do snapshot é 32 MiB.",
    )
    .into()
}

fn identifier(s: &str) -> bool {
    !s.is_empty() && !s.contains('\0') && s.len() <= 255
}

impl Document {
    fn from_catalog(schema: String, catalog: Snapshot) -> Self {
        Self {
            schema,
            version: VERSION,
            objects: catalog.into_values().collect(),
        }
    }

    fn into_catalog(self) -> Result<(String, Snapshot), String> {
        if self.version != VERSION {
            return Err(tr(
                "Unsupported snapshot version.",
                "Versão de snapshot não suportada.",
            )
            .into());
        }
        if !identifier(&self.schema)
            || self.schema.starts_with("pg_")
            || self.schema == "information_schema"
        {
            return Err(invalid());
        }
        let mut map = Snapshot::new();
        let mut names = BTreeSet::new();
        for o in self.objects {
            let root = match o.kind.as_str() {
                "table" | "view" | "sequence" => true,
                "column" | "index" | "primaryKey" | "foreignKey" | "check" | "unique"
                | "ownership" => false,
                _ => return Err(invalid()),
            };
            if !identifier(&o.name)
                || o.def.contains('\0')
                || o.expr.as_ref().is_some_and(|s| s.contains('\0'))
                || o.refs.iter().any(|r| !identifier(r))
                || (root && (!o.parent.is_empty() || !names.insert(o.name.clone())))
                || (!root && !identifier(&o.parent))
                || map.insert(o.key(), o).is_some()
            {
                return Err(invalid());
            }
        }
        if map
            .values()
            .any(|o| !o.parent.is_empty() && !names.contains(&o.parent))
        {
            return Err(invalid());
        }
        Ok((self.schema, map))
    }
}

fn read_file(path: &Path) -> Result<Document, String> {
    let mut data = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_BYTES {
        return Err(size_error());
    }
    let doc: Document = serde_json::from_slice(&data).map_err(|_| invalid())?;
    let (schema, catalog) = doc.into_catalog()?;
    Ok(Document::from_catalog(schema, catalog))
}

#[tauri::command]
pub async fn open_schema_snapshot(
    window: WebviewWindow,
) -> Result<Option<(String, Document)>, String> {
    let Some(path) = choose(window, "sacischema", false).await? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let name = path
            .file_name()
            .ok_or_else(invalid)?
            .to_string_lossy()
            .into_owned();
        Ok(Some((name, read_file(&path)?)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_schema_snapshot(
    window: WebviewWindow,
    endpoint: Endpoint,
    session: tauri::State<'_, Session>,
) -> Result<Option<String>, String> {
    let Some(path) = choose(window, "sacischema", true).await? else {
        return Ok(None);
    };
    let (schema, data) = Input::Live(endpoint).read(&session).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let doc = Document::from_catalog(schema, data);
        let mut bytes = serde_json::to_vec_pretty(&doc).map_err(|_| invalid())?;
        bytes.push(b'\n');
        if bytes.len() as u64 > MAX_BYTES {
            return Err(size_error());
        }
        let name = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or_else(invalid)?;
        storage::write_atomic(path.parent().ok_or_else(invalid)?, name, |temp| {
            temp.write_all(&bytes).map_err(|e| e.to_string())
        })?;
        Ok(Some(name.to_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn table() -> Object {
        Object {
            kind: "table".into(),
            name: "orders".into(),
            ..Default::default()
        }
    }
    #[test]
    fn stable_document_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let data = Snapshot::from([(table().key(), table())]);
        let doc = Document::from_catalog("public".into(), data.clone());
        storage::write_json(dir.path(), "qa.sacischema", &doc).unwrap();
        let loaded = read_file(&dir.path().join("qa.sacischema")).unwrap();
        assert_eq!(
            serde_json::to_string(&doc).unwrap(),
            serde_json::to_string(&loaded).unwrap()
        );
        assert_eq!(loaded.into_catalog().unwrap().1, data);
    }
    #[test]
    fn rejects_invalid_files() {
        for objects in [
            vec![table(), table()],
            vec![Object {
                kind: "column".into(),
                parent: "missing".into(),
                ..table()
            }],
            vec![Object {
                kind: "unknown".into(),
                ..table()
            }],
        ] {
            assert!(Document {
                version: 1,
                schema: "public".into(),
                objects
            }
            .into_catalog()
            .is_err());
        }
        assert!(Document {
            version: 2,
            schema: "public".into(),
            objects: vec![]
        }
        .into_catalog()
        .is_err());
    }
}
