use crate::{
    catalog::{quote_identifier, CatalogScope},
    database::{amazon_rds_roots, Session},
    i18n::tr,
    query_history::{self, HistoryConnection},
    storage, tools,
};
use base64::prelude::{Engine as _, BASE64_STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Seek, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, State, WebviewWindow};
use tokio_postgres::{
    config::{Host, SslMode},
    Config,
};
use uuid::Uuid;

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Full,
    Structure,
    Data,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Operation {
    Dump {
        compression: u8,
        schemas: Vec<String>,
        tables: Vec<(String, String)>,
    },
    Restore {
        archive: Uuid,
        ids: Option<Vec<u32>>,
        confirmation: String,
    },
}

#[derive(Serialize, Deserialize)]
pub struct Record {
    pub connection: HistoryConnection,
    pub at: u64,
    restore: bool,
    mode: Mode,
    file: String,
    success: bool,
    count: usize,
}

#[derive(Serialize, Clone)]
pub struct Archive {
    id: Uuid,
    file: String,
    entries: Vec<(u32, String)>,
}

#[derive(Default)]
pub struct ArchiveSlot(Mutex<Option<(Archive, File)>>);

fn invalid() -> String {
    tr(
        "Invalid selection. Choose again.",
        "Seleção inválida. Selecione novamente.",
    )
    .into()
}

fn io_error(e: std::io::Error) -> String {
    e.to_string()
}

fn program(tool: &str, override_dir: Option<&Path>, bundled: Option<&Path>) -> PathBuf {
    override_dir
        .filter(|dir| dir.is_absolute())
        .or(bundled)
        .map_or_else(|| tool.into(), |dir| dir.join(tool))
}

fn command(tool: &str) -> Command {
    let override_dir = std::env::var_os("SACI_PG_BIN").map(PathBuf::from);
    #[cfg(windows)]
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("pg-tools")));
    #[cfg(not(windows))]
    let bundled: Option<PathBuf> = None;
    let mut cmd = Command::new(program(tool, override_dir.as_deref(), bundled.as_deref()));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().to_ascii_uppercase().starts_with("PG") {
            cmd.env_remove(key);
        }
    }
    cmd.env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    cmd
}

fn missing(tool: &str, e: std::io::Error) -> String {
    #[cfg(windows)]
    let hint = tr(
        "Repair the Saci installation or check SACI_PG_BIN.",
        "Repare a instalação do Saci ou confira SACI_PG_BIN.",
    );
    #[cfg(not(windows))]
    let hint = tr(
        "Check the PostgreSQL tools in PATH or SACI_PG_BIN.",
        "Verifique as ferramentas do PostgreSQL no PATH ou em SACI_PG_BIN.",
    );
    format!("{tool}: {hint} ({e})")
}

// libpq accepts one sslrootcert file, so keep the system roots alongside AWS's.
fn root_bundle(aws: &[u8]) -> std::io::Result<tempfile::NamedTempFile> {
    let mut file = tempfile::NamedTempFile::new()?;
    let mut pem = aws.to_vec();
    pem.push(b'\n');
    for cert in rustls_native_certs::load_native_certs().certs {
        pem.extend_from_slice(b"-----BEGIN CERTIFICATE-----\n");
        for line in BASE64_STANDARD.encode(cert.as_ref()).as_bytes().chunks(64) {
            pem.extend_from_slice(line);
            pem.push(b'\n');
        }
        pem.extend_from_slice(b"-----END CERTIFICATE-----\n");
    }
    file.write_all(&pem)?;
    Ok(file)
}

fn connect(cmd: &mut Command, c: &Config) -> Result<Option<tempfile::NamedTempFile>, String> {
    let [Host::Tcp(host)] = c.get_hosts() else {
        return Err(invalid());
    };
    if host.contains(',') || host.starts_with('/') || host.starts_with('@') {
        return Err(invalid());
    }
    let db = c
        .get_dbname()
        .ok_or_else(invalid)?
        .replace('\\', "\\\\")
        .replace('\'', "\\'");
    cmd.arg("--no-password")
        .arg("--verbose")
        .arg(format!("--dbname=dbname='{db}'"))
        .env("PGHOST", host)
        .env("PGPORT", c.get_ports()[0].to_string())
        .env("PGUSER", c.get_user().ok_or_else(invalid)?)
        .env(
            "PGPASSWORD",
            std::str::from_utf8(c.get_password().unwrap_or_default()).map_err(|_| invalid())?,
        )
        .env("PGCONNECT_TIMEOUT", "15")
        .env("PGGSSENCMODE", "disable");
    if let Some(options) = c.get_options() {
        cmd.env("PGOPTIONS", options);
    }
    if c.get_ssl_mode() == SslMode::Require {
        cmd.env("PGSSLMODE", "verify-full");
        if let Some(aws) = amazon_rds_roots(host) {
            let roots = root_bundle(aws).map_err(io_error)?;
            cmd.env("PGSSLROOTCERT", roots.path());
            return Ok(Some(roots));
        }
        cmd.env("PGSSLROOTCERT", "system");
    } else {
        cmd.env("PGSSLMODE", "disable");
    }
    Ok(None)
}

fn toc(bytes: &[u8]) -> Vec<(u32, String)> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter_map(|line| {
            let (id, desc) = line.split_once(';')?;
            let label = desc.trim_start().splitn(3, ' ').nth(2)?;
            Some((id.parse().ok()?, label.to_owned()))
        })
        .collect()
}

#[tauri::command]
pub async fn inspect_archive(
    window: WebviewWindow,
    slot: State<'_, ArchiveSlot>,
) -> Result<Option<Archive>, String> {
    let Some(path) = tools::choose(window, "backup", false).await? else {
        return Ok(None);
    };
    let (archive, file) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let file = File::open(&path).map_err(io_error)?;
        let output = command("pg_restore")
            .arg("--list")
            .stdin(file.try_clone().map_err(io_error)?)
            .stdout(Stdio::piped())
            .output()
            .map_err(|e| missing("pg_restore", e))?;
        if !output.status.success() {
            return Err(tr(
                "Invalid archive or incompatible pg_restore.",
                "Arquivo inválido ou pg_restore incompatível.",
            )
            .into());
        }
        Ok((
            Archive {
                id: Uuid::new_v4(),
                file: basename(&path)?,
                entries: toc(&output.stdout),
            },
            file,
        ))
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut locked = slot.0.lock().map_err(|_| invalid())?;
    *locked = Some((archive.clone(), file));
    Ok(Some(archive))
}

#[tauri::command]
pub fn release_archive(slot: State<'_, ArchiveSlot>, id: Uuid) -> Result<(), String> {
    let mut locked = slot.0.lock().map_err(|_| invalid())?;
    if locked.as_ref().is_some_and(|(a, _)| a.id == id) {
        *locked = None;
    }
    Ok(())
}

fn basename(path: &Path) -> Result<String, String> {
    path.file_name()
        .and_then(|v| v.to_str())
        .map(String::from)
        .ok_or_else(invalid)
}

fn dump_args(
    cmd: &mut Command,
    compression: u8,
    schemas: &[String],
    tables: &[(String, String)],
) -> Result<(), String> {
    if compression > 9 || (!schemas.is_empty() && !tables.is_empty()) {
        return Err(invalid());
    }
    cmd.arg("--format=custom")
        .arg(format!("--compress={compression}"))
        .arg("--strict-names");
    for name in schemas {
        cmd.arg(format!("--schema={}", quote_identifier(name)));
    }
    for (schema, table) in tables {
        cmd.arg(format!(
            "--table={}.{}",
            quote_identifier(schema),
            quote_identifier(table)
        ));
    }
    Ok(())
}

fn selection(archive: &Archive, ids: Vec<u32>) -> Result<tempfile::NamedTempFile, String> {
    let mut wanted: HashSet<_> = ids.into_iter().collect();
    if wanted.is_empty() {
        return Err(invalid());
    }
    let mut list = tempfile::NamedTempFile::new().map_err(io_error)?;
    for (id, _) in &archive.entries {
        if wanted.remove(id) {
            writeln!(list, "{id};").map_err(io_error)?;
        }
    }
    if !wanted.is_empty() {
        return Err(invalid());
    }
    Ok(list)
}

fn execute(cmd: &mut Command, progress: &Channel<String>) -> Result<(), String> {
    let mut child = cmd
        .spawn()
        .map_err(|e| missing(&cmd.get_program().to_string_lossy(), e))?;
    let secret = cmd.get_envs().find_map(|(name, value)| {
        (name == "PGPASSWORD")
            .then_some(value)?
            .and_then(|v| v.to_str())
            .filter(|v| !v.is_empty())
    });
    let mut last = None;
    let mut error = None;
    for bytes in BufReader::new(child.stderr.take().unwrap())
        .split(b'\n')
        .map_while(Result::ok)
    {
        let line = String::from_utf8_lossy(&bytes);
        if !line.starts_with("pg_dump:") && !line.starts_with("pg_restore:") {
            continue;
        }
        let line = match secret {
            Some(password) if line.contains(password) => line.replace(password, "•••").into(),
            _ => line,
        };
        if line.contains(": error:") {
            error.get_or_insert_with(|| line.chars().take(400).collect::<String>());
        } else if error.is_none()
            && last.is_none_or(|t: Instant| t.elapsed() > Duration::from_millis(120))
        {
            let _ = progress.send(line.trim().chars().take(240).collect());
            last = Some(Instant::now());
        }
    }
    if child.wait().map_err(io_error)?.success() {
        Ok(())
    } else {
        Err(error.unwrap_or_else(|| {
            tr(
                "PostgreSQL operation failed.",
                "Falha na operação do PostgreSQL.",
            )
            .into()
        }))
    }
}

#[tauri::command]
pub async fn backup_history(
    scope: CatalogScope,
    session: State<'_, Session>,
    app: AppHandle,
) -> Result<Vec<Record>, String> {
    let source = session.history_source(&scope).await.ok_or_else(invalid)?;
    if source.target.policy.private {
        return Ok(vec![]);
    }
    query_history::with_history(&app, move |h, _| {
        Ok(h.backups
            .into_iter()
            .filter(|r| r.connection.matches(&source))
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn run_backup(
    window: WebviewWindow,
    app: AppHandle,
    session: State<'_, Session>,
    slot: State<'_, ArchiveSlot>,
    scope: CatalogScope,
    mode: Mode,
    operation: Operation,
    progress: Channel<String>,
) -> Result<Option<String>, String> {
    let connection = session.history_source(&scope).await.ok_or_else(invalid)?;
    let catalog = scope.resolve(&session).await?;
    let restore = matches!(operation, Operation::Restore { .. });
    let mut cmd = command(if restore { "pg_restore" } else { "pg_dump" });
    match mode {
        Mode::Structure => {
            cmd.arg("--schema-only");
        }
        Mode::Data => {
            cmd.arg("--data-only");
        }
        Mode::Full => {}
    }
    let mut list = None;
    let (file, path, count) = match operation {
        Operation::Dump {
            compression,
            schemas,
            tables,
        } => {
            dump_args(&mut cmd, compression, &schemas, &tables)?;
            let Some(path) = tools::choose(window, "backup", true).await? else {
                return Ok(None);
            };
            (basename(&path)?, Some(path), schemas.len() + tables.len())
        }
        Operation::Restore {
            archive,
            ids,
            confirmation,
        } => {
            if catalog.policy.read_only || confirmation != connection.target.database {
                return Err(invalid());
            }
            let (a, mut input) = slot
                .0
                .lock()
                .map_err(|_| invalid())?
                .take()
                .ok_or_else(invalid)?;
            if a.id != archive {
                return Err(invalid());
            }
            input.rewind().map_err(io_error)?;
            cmd.stdin(input)
                .arg("--single-transaction")
                .arg("--no-owner")
                .arg("--no-privileges");
            let count = ids.as_ref().map_or(0, Vec::len);
            if let Some(ids) = ids {
                let temp = selection(&a, ids)?;
                cmd.arg("--use-list").arg(temp.path());
                list = Some(temp);
            }
            (a.file, None, count)
        }
    };
    let _permit = if let Some(slots) = &catalog.slots {
        Some(
            slots
                .clone()
                .try_acquire_owned()
                .map_err(|_| tr("Session limit reached.", "Limite de sessões atingido."))?,
        )
    } else {
        None
    };
    let name = file.clone();
    let record_history = !catalog.policy.private && catalog.policy.retention_days != Some(0);
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let _list = list;
        let _roots = connect(&mut cmd, &catalog.config)?;
        if let Some(path) = path {
            storage::write_atomic(path.parent().ok_or_else(invalid)?, &name, |temp| {
                cmd.stdout(temp.as_file().try_clone().map_err(io_error)?);
                execute(&mut cmd, &progress)
            })
        } else {
            execute(&mut cmd, &progress)
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    if record_history {
        let record = Record {
            connection,
            at: query_history::now_ms(),
            mode,
            file: file.clone(),
            restore,
            count,
            success: outcome.is_ok(),
        };
        if query_history::record_backup(&app, record).await.is_err() && outcome.is_ok() {
            return Ok(Some(format!(
                "{file} · {}",
                tr("History unavailable", "Histórico indisponível")
            )));
        }
    }
    outcome.map(|_| Some(file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absolute_override_precedes_bundled_clients_then_path() {
        let custom = std::env::temp_dir();
        let bundle = custom.join("pg-tools");
        for tool in ["pg_dump", "pg_restore"] {
            assert_eq!(
                program(tool, Some(&custom), Some(&bundle)),
                custom.join(tool)
            );
            assert_eq!(
                program(tool, Some(Path::new(".")), Some(&bundle)),
                bundle.join(tool)
            );
            assert_eq!(program(tool, None, Some(&bundle)), bundle.join(tool));
            assert_eq!(program(tool, None, None), Path::new(tool));
        }
    }

    #[test]
    fn filters_are_literal_and_cannot_silently_override_each_other() {
        let mut cmd = command("pg_dump");
        let tables = vec![("a.b".into(), "A*\"?".into())];
        dump_args(&mut cmd, 0, &[], &tables).unwrap();
        assert!(cmd
            .get_args()
            .any(|arg| arg == "--table=\"a.b\".\"A*\"\"?\""));
        assert!(cmd.get_args().any(|arg| arg == "--compress=0"));
        assert!(dump_args(&mut cmd, 10, &[], &[]).is_err());
        assert!(dump_args(&mut cmd, 6, &["sales".into()], &tables).is_err());
    }

    #[test]
    fn restore_accepts_only_known_ids_in_archive_order() {
        let entries =
            toc(b"; header\r\n7; 2615 42 SCHEMA - a b user\r\n2; 0 4 TABLE DATA a b t user\r\n");
        assert_eq!(entries[0].1, "SCHEMA - a b user");
        let archive = Archive {
            id: Uuid::new_v4(),
            file: "qa.backup".into(),
            entries,
        };
        assert!(selection(&archive, vec![]).is_err());
        assert!(selection(&archive, vec![99]).is_err());
        let list = selection(&archive, vec![2, 7, 2]).unwrap();
        assert_eq!(std::fs::read_to_string(list.path()).unwrap(), "7;\n2;\n");
    }

    #[test]
    fn rds_clients_keep_the_root_bundle_only_for_the_operation() {
        let host = "db.example.us-east-1.RDS.AMAZONAWS.COM.";
        let mut config = Config::new();
        config
            .host(host)
            .port(5432)
            .user("user")
            .dbname("db")
            .ssl_mode(SslMode::Require);
        for tool in ["pg_dump", "pg_restore"] {
            let mut cmd = command(tool);
            let file = connect(&mut cmd, &config).unwrap().unwrap();
            let path = file.path().to_owned();
            assert!(cmd
                .get_envs()
                .any(|(k, v)| k == "PGSSLROOTCERT" && v == Some(path.as_os_str())));
            assert!(cmd
                .get_envs()
                .any(|(k, v)| k == "PGSSLMODE" && v == Some("verify-full".as_ref())));
            let pem = std::fs::read(&path).unwrap();
            assert!(pem.starts_with(amazon_rds_roots(host).unwrap()));
            assert!(!native_tls::Certificate::stack_from_pem(&pem)
                .unwrap()
                .is_empty());
            drop(file);
            assert!(!path.exists());
        }
        config.ssl_mode(SslMode::Disable);
        let mut cmd = command("pg_dump");
        assert!(connect(&mut cmd, &config).unwrap().is_none());
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "PGSSLMODE" && v == Some("disable".as_ref())));
    }

    #[test]
    fn connection_is_literal_and_password_stays_out_of_arguments() {
        let mut config = Config::new();
        config
            .host("localhost")
            .port(5432)
            .user("user")
            .dbname("x' host=other")
            .password("secret")
            .ssl_mode(SslMode::Require);
        let mut cmd = command("pg_restore");
        assert!(connect(&mut cmd, &config).unwrap().is_none());
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "PGSSLROOTCERT" && v == Some("system".as_ref())));
        assert!(cmd
            .get_args()
            .any(|arg| arg == "--dbname=dbname='x\\' host=other'"));
        assert!(!cmd
            .get_args()
            .any(|arg| arg.to_string_lossy().contains("secret")));
        assert!(cmd
            .get_envs()
            .any(|(k, v)| k == "PGSSLMODE" && v == Some("verify-full".as_ref())));
    }
}
