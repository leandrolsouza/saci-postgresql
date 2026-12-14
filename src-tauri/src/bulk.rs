use crate::{
    catalog::quote_identifier as ident, csv_export::read_records, database::postgres_error,
};
use bytes::Bytes;
use futures_util::SinkExt;
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{self, Read, Seek, Write},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Instant,
};
use tauri::{ipc::Channel, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::mpsc;
use tokio_postgres::Client;
use uuid::Uuid;

mod xlsx;

type Row = Vec<Option<String>>;
const MAX_RECORD: usize = 32 * 1024 * 1024;
const LIMITS: Option<(usize, usize)> = Some((MAX_RECORD, 16384));
const SEPS: &[u8] = b",;\t|";

enum Source {
    Text(File),
    Excel(Box<xlsx::Workbook>),
}

#[derive(Default)]
pub struct Files {
    source: Mutex<Option<(Uuid, Source, String)>>,
    report: Mutex<Option<(Uuid, File)>>,
}

#[tauri::command]
pub fn bulk_release(files: State<'_, Files>, id: Uuid) {
    files.source.lock().unwrap().take_if(|s| s.0 == id);
    files.report.lock().unwrap().take_if(|s| s.0 == id);
}

#[derive(Serialize)]
pub struct Preview {
    sheet: Option<String>,
    id: Uuid,
    name: String,
    total: u64,
    separator: u8,
    windows: bool,
    rows: Vec<Row>,
}

fn detect(data: &[u8]) -> (u8, bool) {
    let windows = std::str::from_utf8(data).is_err_and(|e| e.error_len().is_some());
    let mut counts = [0; 4];
    let mut quoted = false;
    for &b in data {
        if b == b'"' {
            quoted = !quoted
        } else if !quoted {
            if matches!(b, b'\r' | b'\n') {
                break;
            }
            if let Some(i) = SEPS.iter().position(|&s| s == b) {
                counts[i] += 1;
            }
        }
    }
    let best = counts.iter().max().unwrap();
    (
        SEPS[counts.iter().position(|c| c == best).unwrap()],
        windows,
    )
}

fn preview(
    file: &mut File,
    id: Uuid,
    name: String,
    separator: Option<u8>,
    windows: Option<bool>,
) -> io::Result<Preview> {
    file.rewind()?;
    let mut sample = Vec::new();
    file.take(65536).read_to_end(&mut sample)?;
    let (sep, win) = detect(&sample);
    let separator = separator.filter(|s| SEPS.contains(s)).unwrap_or(sep);
    let windows = windows.unwrap_or(win);
    file.rewind()?;
    let mut rows = vec![];
    let mut size = 0;
    let result = read_records(&mut *file, separator, windows, LIMITS, |mut row| {
        for v in row.iter_mut().flatten() {
            if v.len() > 256 {
                *v = v.chars().take(128).collect();
            }
            size += v.len();
        }
        rows.push(row);
        if rows.len() == 6 || size > 65536 {
            return Err(io::Error::other("prévia"));
        }
        Ok(())
    });
    if rows.is_empty() {
        if result.is_ok() {
            return Err(io::Error::other("Arquivo vazio."));
        }
        // Keep the file available for manual delimiter/encoding overrides.
        if let Err(e) = result {
            if e.kind() != io::ErrorKind::Other {
                return Err(e);
            }
        }
    }
    Ok(Preview {
        sheet: None,
        id,
        name,
        total: file.metadata()?.len(),
        separator,
        windows,
        rows,
    })
}

#[tauri::command]
pub async fn bulk_preview(
    window: WebviewWindow,
    files: State<'_, Files>,
    id: Option<Uuid>,
    separator: Option<u8>,
    windows: Option<bool>,
) -> Result<Option<Preview>, String> {
    let (id, mut source, name) = if let Some(id) = id {
        files
            .source
            .lock()
            .unwrap()
            .take_if(|s| s.0 == id)
            .ok_or("Selecione o arquivo novamente.")?
    } else {
        let Some(path) = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("CSV / TSV / Excel", &["csv", "tsv", "txt", "xlsx"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        let file = File::open(&path).map_err(|e| e.to_string())?;
        let source = if path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("xlsx"))
        {
            Source::Excel(Box::new(
                tokio::task::spawn_blocking(move || xlsx::Workbook::open(file))
                    .await
                    .map_err(|e| e.to_string())?
                    .map_err(|e| format!("XLSX inválido. {e}"))?,
            ))
        } else {
            Source::Text(file)
        };
        (
            Uuid::new_v4(),
            source,
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        )
    };
    let (data, source) = tokio::task::spawn_blocking(move || {
        let data = match &mut source {
            Source::Text(file) => preview(file, id, name, separator, windows)
                .map_err(|e| format!("Verifique o delimitador e a codificação. {e}"))?,
            Source::Excel(book) => Preview {
                id,
                name,
                sheet: Some(book.name.clone()),
                total: book.size,
                separator: b',',
                windows: false,
                rows: book
                    .preview()
                    .map_err(|e| format!("Erro na planilha XLSX. {e}"))?,
            },
        };
        Ok::<_, String>((data, source))
    })
    .await
    .map_err(|e| e.to_string())??;
    *files.source.lock().unwrap() = Some((id, source, data.name.clone()));
    Ok(Some(data))
}

#[tauri::command]
pub async fn bulk_report(
    window: WebviewWindow,
    files: State<'_, Files>,
    id: Uuid,
) -> Result<(), String> {
    let Some(path) = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name("rejeitados.tsv")
        .blocking_save_file()
    else {
        return Ok(());
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let mut slot = files.report.lock().unwrap();
    let (_, file) = slot
        .as_mut()
        .filter(|s| s.0 == id)
        .ok_or("Relatório indisponível.")?;
    (|| -> io::Result<()> {
        file.rewind()?;
        let mut out = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        io::copy(file, &mut out)?;
        out.persist(path)?;
        Ok(())
    })()
    .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct Options {
    id: Uuid,
    separator: u8,
    windows: bool,
    header: bool,
    schema: String,
    table: String,
    mapping: Vec<Option<String>>,
    pub temporary: Option<String>,
    pub confirmation: String,
}
#[derive(Default, Serialize, Clone)]
pub struct Progress {
    bytes: u64,
    total: u64,
    accepted: u64,
    rejected: u64,
}
#[derive(Serialize)]
pub struct Summary {
    progress: Progress,
    examples: Vec<String>,
    id: Uuid,
}
struct Report {
    state: Summary,
    file: File,
}
impl Report {
    fn reject(&mut self, n: u64, reason: &str) -> Result<(), String> {
        self.state.progress.rejected += 1;
        let reason = reason.replace(['\r', '\n', '\t'], " ");
        if self.state.examples.len() < 10 {
            self.state.examples.push(format!("{n} · {reason}"))
        }
        writeln!(self.file, "{n}\t{reason}").map_err(|e| e.to_string())
    }
}

struct Meter<'a>(File, &'a AtomicU64);
impl Read for Meter<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.0.read(buf)?;
        self.1.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}
struct Batch {
    rows: Vec<(u64, Result<Bytes, String>)>,
    bytes: u64,
}
fn produce(source: Source, opts: Options, tx: mpsc::Sender<Batch>) -> io::Result<()> {
    let count = AtomicU64::new(0);
    let mut n = 0;
    let mut rows = vec![];
    let mut size = 0;
    let flush = |rows: &mut Vec<_>| {
        tx.blocking_send(Batch {
            rows: std::mem::take(rows),
            bytes: count.load(Ordering::Relaxed),
        })
        .map_err(|_| io::Error::other("Cancelado"))
    };
    let mut emit = |number: u64, row: Row, error: Option<String>| {
        n += 1;
        if opts.header && n == 1 {
            return Ok(());
        }
        let line = if let Some(reason) = error {
            Err(reason)
        } else if row.len() != opts.mapping.len() {
            Err("Quantidade de campos diferente do mapeamento".to_string())
        } else {
            let mut line = String::new();
            for (field, target) in row.into_iter().zip(&opts.mapping) {
                if target.is_none() {
                    continue;
                }
                if let Some(v) = field {
                    line.push('"');
                    line.push_str(&v.replace('"', "\"\""));
                    line.push('"');
                }
                line.push(',');
            }
            line.pop();
            line.push('\n');
            size += line.len();
            Ok(Bytes::from(line))
        };
        rows.push((number, line));
        if size >= 1024 * 1024 || rows.len() >= 4096 {
            flush(&mut rows)?;
            size = 0;
        }
        Ok::<_, io::Error>(())
    };
    match source {
        Source::Text(file) => {
            let mut record = 0u64;
            read_records(
                Meter(file, &count),
                opts.separator,
                opts.windows,
                LIMITS,
                |row| {
                    record += 1;
                    emit(record, row, None)
                },
            )
            .map_err(|e| {
                io::Error::other(format!(
                    "Registro {}. Verifique a estrutura e a codificação do CSV. {e}",
                    record + 1
                ))
            })?;
        }
        Source::Excel(mut book) => {
            let total = book.size;
            book.read(|mut row, last| {
                if tx.is_closed() {
                    return Ok(false);
                }
                if last > 1 {
                    count.store(
                        total.saturating_mul(row.number.min(last)) / last,
                        Ordering::Relaxed,
                    );
                }
                let error = row
                    .errors
                    .into_iter()
                    .find(|(col, _)| opts.mapping.get(*col).is_some_and(Option::is_some))
                    .map(|(_, reason)| reason);
                if row.fields.len() < opts.mapping.len() {
                    row.fields.resize(opts.mapping.len(), None);
                }
                emit(row.number, row.fields, error)?;
                Ok(true)
            })?;
            count.store(total, Ordering::Relaxed);
        }
    }
    if !rows.is_empty() {
        flush(&mut rows)?
    }
    Ok(())
}

async fn sql(client: &Client, statement: &str) -> Result<(), String> {
    client
        .batch_execute(statement)
        .await
        .map_err(postgres_error)
}

async fn copy(
    client: &Client,
    statement: &str,
    rows: &[(u64, Bytes)],
) -> Result<u64, tokio_postgres::Error> {
    let sink = client.copy_in(statement).await?;
    tokio::pin!(sink);
    for (_, line) in rows {
        sink.as_mut().feed(line.clone()).await?
    }
    sink.as_mut().finish().await
}

async fn load(
    client: &Client,
    opts: Options,
    files: &Files,
    progress: &Channel<Progress>,
) -> Result<Summary, String> {
    let columns: Vec<_> = opts.mapping.iter().flatten().collect();
    if !SEPS.contains(&opts.separator)
        || columns.is_empty()
        || columns.len()
            != columns
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
        || columns
            .iter()
            .copied()
            .chain([&opts.schema, &opts.table])
            .chain(opts.temporary.iter())
            .any(|s| s.is_empty() || s.len() > 63 || s.contains('\0'))
    {
        return Err("Destino ou mapeamento inválido.".into());
    }
    let cols = columns
        .iter()
        .map(|c| ident(c))
        .collect::<Vec<_>>()
        .join(", ");
    let source = format!("{}.{}", ident(&opts.schema), ident(&opts.table));
    let target = if let Some(temp) = &opts.temporary {
        let name = ident(temp);
        sql(
            client,
            &format!("CREATE TEMP TABLE {name} AS SELECT {cols} FROM {source} WITH NO DATA"),
        )
        .await?;
        format!("pg_temp.{name}")
    } else {
        source
    };
    let statement = format!("COPY {target} ({cols}) FROM STDIN WITH (FORMAT csv, ENCODING 'UTF8')");
    let (_, mut source, _) = files
        .source
        .lock()
        .unwrap()
        .take_if(|s| s.0 == opts.id)
        .ok_or("Selecione o arquivo novamente.")?;
    let total = match &mut source {
        Source::Text(file) => {
            file.rewind().map_err(|e| e.to_string())?;
            file.metadata().map_err(|e| e.to_string())?.len()
        }
        Source::Excel(book) => book.size,
    };
    let mut report = Report {
        state: Summary {
            id: opts.id,
            examples: vec![],
            progress: Progress {
                total,
                ..Default::default()
            },
        },
        file: tempfile::tempfile().map_err(|e| e.to_string())?,
    };
    writeln!(report.file, "Registro\tMotivo").map_err(|e| e.to_string())?;
    let (tx, mut rx) = mpsc::channel(2);
    let reader = tokio::task::spawn_blocking(move || produce(source, opts, tx));
    let mut last = Instant::now();
    while let Some(batch) = rx.recv().await {
        let mut valid = Vec::new();
        let mut rejected = Vec::new();
        for (n, line) in batch.rows {
            match line {
                Ok(line) => valid.push((n, line)),
                Err(reason) => rejected.push((n, reason)),
            }
        }
        // Retry only data and integrity errors, keeping source order for unique keys.
        let mut stack = vec![valid.as_slice()];
        while let Some(rows) = stack.pop() {
            if rows.is_empty() {
                continue;
            }
            sql(client, "SAVEPOINT saci_copy").await?;
            match copy(client, &statement, rows).await {
                Ok(n) => report.state.progress.accepted += n,
                Err(e) => {
                    let Some(db) = e
                        .as_db_error()
                        .filter(|d| matches!(&d.code().code()[..2], "22" | "23"))
                    else {
                        return Err(postgres_error(e));
                    };
                    sql(client, "ROLLBACK TO saci_copy").await?;
                    if rows.len() == 1 {
                        rejected.push((
                            rows[0].0,
                            format!("[{}] {}", db.code().code(), db.message()),
                        ));
                    } else {
                        let (left, right) = rows.split_at(rows.len() / 2);
                        stack.extend([right, left]);
                    }
                }
            }
            sql(client, "RELEASE SAVEPOINT saci_copy").await?;
            if last.elapsed().as_millis() >= 100 {
                progress
                    .send(report.state.progress.clone())
                    .map_err(|e| e.to_string())?;
                last = Instant::now();
            }
        }
        // Parser errors and COPY failures are discovered at different times.
        rejected.sort_unstable_by_key(|(number, _)| *number);
        for (number, reason) in rejected {
            report.reject(number, &reason)?;
        }
        report.state.progress.bytes = batch.bytes;
        if last.elapsed().as_millis() >= 100 {
            progress
                .send(report.state.progress.clone())
                .map_err(|e| e.to_string())?;
            last = Instant::now();
        }
    }
    reader
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if report.state.progress.accepted + report.state.progress.rejected == 0 {
        return Err("Nenhum registro de dados.".into());
    }
    *files.report.lock().unwrap() = Some((report.state.id, report.file));
    Ok(report.state)
}

pub(crate) async fn run(
    client: &Client,
    opts: Options,
    files: &Files,
    progress: &Channel<Progress>,
    mut cancel: mpsc::Receiver<tokio::sync::oneshot::Sender<Result<bool, String>>>,
) -> Result<Summary, String> {
    sql(client, "BEGIN").await?;
    let result = tokio::select! {
        biased;
        Some(reply)=cancel.recv()=>{
            let _=reply.send(Ok(true));
            let _=crate::database::send_cancel(&client.cancel_token()).await;
            Err("Importação cancelada.".into())
        }
        result=load(client,opts,files,progress)=>result,
    };
    match result {
        Ok(summary) => {
            sql(client, "COMMIT").await?;
            Ok(summary)
        }
        Err(e) => {
            sql(client, "ROLLBACK").await?;
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{open_client, qa_config};

    fn source(data: &[u8]) -> (Files, Options) {
        let files = Files::default();
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(data).unwrap();
        let id = Uuid::new_v4();
        *files.source.lock().unwrap() = Some((id, Source::Text(file), "teste.csv".into()));
        (
            files,
            Options {
                id,
                separator: b';',
                windows: false,
                header: true,
                schema: "pg_temp".into(),
                table: "origem".into(),
                mapping: vec![Some("nome".into()), None, Some("id".into())],
                temporary: None,
                confirmation: "saci_qa".into(),
            },
        )
    }

    fn spreadsheet(extra: u32) -> xlsx::Workbook {
        use rust_xlsxwriter::{Formula, Workbook};
        let mut book = Workbook::new();
        let sheet = book.add_worksheet();
        sheet.set_name("Pedidos").unwrap();
        sheet.write_string(1, 0, "nome").unwrap();
        sheet.write_string(1, 2, "id").unwrap();
        sheet.write_string(2, 0, "João,\n\"teste\"").unwrap();
        sheet.write_number(2, 2, 1).unwrap();
        let error = Formula::new("=1/0").set_result("#DIV/0!");
        sheet.write_formula(2, 1, &error).unwrap();
        sheet.write_formula(4, 0, &error).unwrap();
        sheet.write_number(4, 2, 2).unwrap();
        sheet.write_string(5, 2, "inválido").unwrap();
        sheet.write_number(6, 2, 3).unwrap();
        sheet.write_string(7, 0, r"\E").unwrap();
        sheet.write_number(7, 2, 4).unwrap();
        for i in 0..extra {
            sheet.write_number(8 + i, 2, 5 + i).unwrap();
        }
        book.add_worksheet()
            .write_string(0, 0, "outra aba")
            .unwrap();
        let mut file = tempfile::tempfile().unwrap();
        book.save_to_writer(&mut file).unwrap();
        file.rewind().unwrap();
        xlsx::Workbook::open(file).unwrap()
    }

    #[test]
    fn xlsx_sparse_rows_and_errors() {
        let mut book = spreadsheet(0);
        assert_eq!(book.name, "Pedidos");
        let sample = book.preview().unwrap();
        assert_eq!(
            sample[0],
            vec![Some("nome".into()), None, Some("id".into())]
        );
        let (_, opts) = source(b"");
        let (tx, mut rx) = mpsc::channel(1);
        produce(Source::Excel(Box::new(book)), opts, tx).unwrap();
        let batch = rx.try_recv().unwrap();
        assert_eq!(batch.rows.len(), 5);
        assert_eq!(
            batch.rows[0].1.as_ref().unwrap().as_ref(),
            "\"João,\n\"\"teste\"\"\",\"1\"\n".as_bytes()
        );
        assert_eq!(batch.rows[1].0, 5);
        assert!(batch.rows[1].1.as_ref().unwrap_err().contains("#DIV/0!"));
        assert_eq!(batch.rows[3].1.as_ref().unwrap().as_ref(), b",\"3\"\n");
        assert_eq!(batch.rows[4].1.as_ref().unwrap().as_ref(), b"\"\",\"4\"\n");
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn xlsx_copy_and_report() {
        let c = open_client(&qa_config()).await.unwrap();
        sql(&c, "CREATE TEMP TABLE origem(id int primary key,nome text)")
            .await
            .unwrap();
        let (files, opts) = source(b"");
        let mut book = spreadsheet(9000);
        assert_eq!(book.preview().unwrap().len(), 6);
        *files.source.lock().unwrap() = Some((
            opts.id,
            Source::Excel(Box::new(book)),
            "pedidos.xlsx".into(),
        ));
        let result = run(
            &c,
            opts,
            &files,
            &Channel::new(|_| Ok(())),
            mpsc::channel(1).1,
        )
        .await
        .unwrap();
        assert_eq!(result.progress.accepted, 9003);
        assert_eq!(result.progress.rejected, 2);
        let mut report = files.report.lock().unwrap().take().unwrap().1;
        report.rewind().unwrap();
        let text = io::read_to_string(report).unwrap();
        assert!(
            text.contains("5\tColuna 1 do Excel") && text.contains("6\t[22P02]"),
            "{text}"
        );
        let row = c
            .query_one("SELECT count(*) FROM origem WHERE nome IS NULL", &[])
            .await
            .unwrap();
        assert_eq!(row.get::<_, i64>(0), 9001);
    }

    #[test]
    fn detect_and_map() {
        assert_eq!(detect(b"\"a,b,c\";id\r\nAndr\xe9;1"), (b';', true));
        assert_eq!(detect("ação\tid".as_bytes()), (b'\t', false));
        assert_eq!(detect(b"name|id\nx|\xc3"), (b'|', false));
        let (files, mut opts) =
            source(b"nome;x;id\r\n\"a;\r\n\"\"b\";x;1\n;x;2\n\"\";x;3\nAndr\xe9;x;4");
        opts.windows = true;
        let (_, mut file, _) = files.source.lock().unwrap().take().unwrap();
        if let Source::Text(f) = &mut file {
            f.rewind().unwrap();
        }
        let (tx, mut rx) = mpsc::channel(2);
        produce(file, opts, tx).unwrap();
        let batch = rx.try_recv().unwrap();
        let lines: Vec<_> = batch.rows.into_iter().map(|(_, v)| v.unwrap()).collect();
        assert_eq!(
            lines.concat(),
            "\"a;\r\n\"\"b\",\"1\"\n,\"2\"\n\"\",\"3\"\n\"André\",\"4\"\n".as_bytes()
        );
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn streaming_copy() {
        let c = open_client(&qa_config()).await.unwrap();
        sql(&c, "CREATE TEMP TABLE origem(id int primary key,nome text)")
            .await
            .unwrap();
        let mut data = String::from("nome;x;id\nbad;x;xyz\n");
        let text = "a".repeat(1024);
        for i in 0..9000 {
            data.push_str(&format!("{text};x;{i}\n"))
        }
        data.push_str("dup;x;1\nextra;x;2;field\n");
        let (files, opts) = source(data.as_bytes());
        let progress = Channel::new(|_| Ok(()));
        let result = run(&c, opts, &files, &progress, mpsc::channel(1).1)
            .await
            .unwrap();
        assert_eq!(result.progress.accepted, 9000);
        assert_eq!(result.progress.rejected, 3);
        assert!(result.examples[1].starts_with("9003 ·"));
        assert!(result.examples[2].starts_with("9004 ·"));
        assert_eq!(result.progress.bytes, data.len() as u64);
        let mut report = String::new();
        let mut slot = files.report.lock().unwrap().take().unwrap();
        slot.1.rewind().unwrap();
        slot.1.read_to_string(&mut report).unwrap();
        assert!(
            report.contains("2\t[22P02]")
                && report.contains("9003\t[23505]")
                && report.contains("9004\t")
        );
        let (files, mut opts) = source(b"nome;x;id\n;x;1\n\"\";x;2\n");
        opts.temporary = Some("resultado".into());
        run(&c, opts, &files, &progress, mpsc::channel(1).1)
            .await
            .unwrap();
        let rows = c
            .query("SELECT nome FROM pg_temp.resultado ORDER BY id", &[])
            .await
            .unwrap();
        assert_eq!(rows[0].get::<_, Option<String>>(0), None);
        assert_eq!(rows[1].get::<_, String>(0), "");
    }

    #[tokio::test]
    #[ignore = "requires disposable saci_qa"]
    async fn rollback_and_cancel() {
        let c = open_client(&qa_config()).await.unwrap();
        sql(&c, "CREATE TEMP TABLE origem(id int,nome text)")
            .await
            .unwrap();
        let mut data = "nome;x;id\n".to_owned() + &"abc;x;1\n".repeat(5000);
        data.push_str("\"unfinished");
        let (files, opts) = source(data.as_bytes());
        let progress = Channel::new(|_| Ok(()));
        assert!(run(&c, opts, &files, &progress, mpsc::channel(1).1)
            .await
            .is_err());
        sql(&c,"CREATE FUNCTION pg_temp.slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(5); RETURN NEW; END $$;
        CREATE TRIGGER slow BEFORE INSERT ON origem FOR EACH ROW EXECUTE FUNCTION pg_temp.slow()").await.unwrap();
        let (files, opts) = source(b"nome;x;id\nabc;x;1\n");
        let (tx, rx) = mpsc::channel(1);
        let cancel = async move {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            let (reply, answer) = tokio::sync::oneshot::channel::<Result<bool, String>>();
            tx.send(reply).await.unwrap();
            assert!(answer.await.unwrap().unwrap());
        };
        let (result, _) = tokio::join!(run(&c, opts, &files, &progress, rx), cancel);
        assert!(matches!(result,Err(e) if e.contains("cancelada")));
        assert!(c
            .query("SELECT * FROM origem", &[])
            .await
            .unwrap()
            .is_empty());
    }
}
