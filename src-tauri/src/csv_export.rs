use crate::i18n::tr;
use std::{
    fs::File,
    io::{self, Seek, SeekFrom, Write},
    path::Path,
    sync::Mutex,
};

use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::{
    fs::File as AsyncFile,
    io::{AsyncWriteExt, BufWriter},
    sync::oneshot,
};
use uuid::Uuid;

use crate::database::Session;

pub(crate) const MEMORY_LIMIT: usize = 64 * 1024;

pub(crate) enum CsvResult {
    Memory(Vec<u8>),
    File(Mutex<File>),
}

enum Buffer {
    Memory(Vec<u8>),
    File(BufWriter<AsyncFile>),
}

pub(crate) struct CsvBuilder {
    buffer: Buffer,
    record: Vec<u8>,
    pub(crate) size: usize,
}

impl CsvBuilder {
    pub(crate) fn new() -> Self {
        Self {
            buffer: Buffer::Memory(Vec::new()),
            record: Vec::new(),
            size: 0,
        }
    }

    pub(crate) async fn append<'a>(
        &mut self,
        fields: impl IntoIterator<Item = Option<&'a str>>,
    ) -> io::Result<()> {
        self.record.clear();
        encode_record(&mut self.record, fields);
        self.size += self.record.len();
        if let Buffer::Memory(bytes) = &mut self.buffer {
            if self.record.len() <= MEMORY_LIMIT - bytes.len() {
                bytes.extend_from_slice(&self.record);
                return Ok(());
            }
            // Larger results use a temporary file owned by the session, independent of the grid limit.
            let file = tokio::task::spawn_blocking(tempfile::tempfile)
                .await
                .map_err(io::Error::other)??;
            let mut writer = BufWriter::with_capacity(MEMORY_LIMIT, AsyncFile::from_std(file));
            writer.write_all(bytes).await?;
            self.buffer = Buffer::File(writer);
        }
        match &mut self.buffer {
            Buffer::File(writer) => writer.write_all(&self.record).await,
            Buffer::Memory(_) => {
                unreachable!("the CSV writer already handled the in-memory buffer")
            }
        }
    }

    pub(crate) async fn finish(self) -> io::Result<CsvResult> {
        match self.buffer {
            Buffer::Memory(bytes) => Ok(CsvResult::Memory(bytes)),
            Buffer::File(mut writer) => {
                writer.flush().await?;
                Ok(CsvResult::File(Mutex::new(
                    writer.into_inner().into_std().await,
                )))
            }
        }
    }
}

fn encode_record<'a>(record: &mut Vec<u8>, fields: impl IntoIterator<Item = Option<&'a str>>) {
    for (index, field) in fields.into_iter().enumerate() {
        if index > 0 {
            record.push(b',');
        }
        let Some(value) = field else { continue };
        if value.is_empty()
            || value == r"\."
            || value
                .bytes()
                .any(|byte| matches!(byte, b',' | b'"' | b'\r' | b'\n'))
        {
            record.push(b'"');
            for (index, part) in value.split('"').enumerate() {
                if index > 0 {
                    record.extend_from_slice(b"\"\"");
                }
                record.extend_from_slice(part.as_bytes());
            }
            record.push(b'"');
        } else {
            record.extend_from_slice(value.as_bytes());
        }
    }
    record.extend_from_slice(b"\r\n");
}

impl CsvResult {
    pub(crate) fn write_to(&self, path: &Path, format: Format) -> io::Result<()> {
        let directory = path.parent().ok_or_else(|| {
            io::Error::other(tr("Invalid destination.", "Local de destino inválido."))
        })?;
        let mut output = tempfile::NamedTempFile::new_in(directory)?;
        match self {
            Self::Memory(bytes) => convert(&bytes[..], output.as_file_mut(), format)?,
            Self::File(file) => {
                let mut file = file.lock().map_err(|_| {
                    io::Error::other(tr("Result unavailable.", "Resultado indisponível."))
                })?;
                file.seek(SeekFrom::Start(0))?;
                convert(&mut *file, output.as_file_mut(), format)?;
            }
        }
        output.as_file().sync_all()?;
        output.persist(path).map_err(|error| error.error)?;
        Ok(())
    }
}

#[tauri::command]
pub async fn export_csv(
    window: WebviewWindow,
    session: State<'_, Session>,
    tab_id: u32,
    result_id: Uuid,
    statement_index: usize,
    format: Option<Format>,
) -> Result<bool, String> {
    let csv = session
        .csv_result(tab_id, result_id, statement_index)
        .await
        .ok_or(tr(
            "This result is unavailable for export.",
            "Este resultado não está disponível para exportação.",
        ))?;
    save(
        window,
        csv,
        format.unwrap_or_default(),
        format!(
            "{}-{tab_id}-{}-{}",
            tr("query", "consulta"),
            tr("result", "resultado"),
            statement_index + 1
        ),
    )
    .await
}

// A read-only AI session ends after the preview. Export exactly those rows without re-running SQL.
#[tauri::command]
pub async fn export_preview(
    window: WebviewWindow,
    columns: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    format: Format,
) -> Result<bool, String> {
    let mut builder = CsvBuilder::new();
    builder
        .append(columns.iter().map(|c| Some(c.as_str())))
        .await
        .map_err(|e| e.to_string())?;
    for row in &rows {
        builder
            .append(row.iter().map(Option::as_deref))
            .await
            .map_err(|e| e.to_string())?;
    }
    let csv = builder.finish().await.map_err(|e| e.to_string())?;
    save(
        window,
        std::sync::Arc::new(csv),
        format,
        tr("preview", "previa").into(),
    )
    .await
}

#[tauri::command]
pub async fn export_table(
    window: WebviewWindow,
    scope: crate::catalog::CatalogScope,
    session: State<'_, Session>,
    relation: crate::relation_data::RelationTarget,
    format: Format,
) -> Result<bool, String> {
    use crate::database::postgres_error;
    use futures_util::{pin_mut, TryStreamExt};
    use tokio_postgres::SimpleQueryMessage;
    let catalog = scope.resolve(&session).await?;
    let client = catalog.open_editor().await?;
    client
        .batch_execute("BEGIN READ ONLY")
        .await
        .map_err(postgres_error)?;
    let sql = format!("SELECT * FROM {}", relation.qualified_name());
    let stream = client
        .simple_query_raw(&sql)
        .await
        .map_err(postgres_error)?;
    pin_mut!(stream);
    let mut builder = CsvBuilder::new();
    while let Some(message) = stream.try_next().await.map_err(postgres_error)? {
        match message {
            SimpleQueryMessage::RowDescription(columns) => builder
                .append(columns.iter().map(|c| Some(c.name())))
                .await
                .map_err(|e| e.to_string())?,
            SimpleQueryMessage::Row(row) => builder
                .append((0..row.len()).map(|i| row.get(i)))
                .await
                .map_err(|e| e.to_string())?,
            _ => {}
        }
    }
    client
        .batch_execute("ROLLBACK")
        .await
        .map_err(postgres_error)?;
    drop(client);
    let csv = builder.finish().await.map_err(|e| e.to_string())?;
    save(
        window,
        std::sync::Arc::new(csv),
        format,
        tr("table", "tabela").into(),
    )
    .await
}

async fn save(
    window: WebviewWindow,
    csv: std::sync::Arc<CsvResult>,
    format: Format,
    name: String,
) -> Result<bool, String> {
    let ext = match format {
        Format::Csv => "csv",
        Format::Json => "json",
        Format::Xlsx => "xlsx",
    };
    let (send, receive) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(tr("Save result", "Salvar resultado"))
        .set_file_name(format!("{name}.{ext}"))
        .add_filter(ext.to_uppercase(), &[ext])
        .save_file(move |choice| {
            let _ = send.send(choice);
        });

    let Some(choice) = receive.await.map_err(|_| {
        tr(
            "Could not open the save dialog.",
            "Não foi possível abrir a janela de salvamento.",
        )
    })?
    else {
        return Ok(false);
    };
    let path = choice.into_path().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || csv.write_to(&path, format))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(true)
}

#[derive(Default, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Csv,
    Json,
    Xlsx,
}

type Record = Vec<Option<String>>;
fn invalid() -> io::Error {
    io::Error::other(tr(
        "Invalid data or spreadsheet limits exceeded.",
        "Dados inválidos ou limites da planilha excedidos.",
    ))
}

// An unquoted empty field is SQL NULL. Standard CSV readers discard this distinction.
fn records(
    input: impl io::Read,
    separator: u8,
    emit: impl FnMut(Record) -> io::Result<()>,
) -> io::Result<()> {
    read_records(input, separator, false, None, emit)
}

pub(crate) fn read_records(
    input: impl io::Read,
    separator: u8,
    windows: bool,
    limits: Option<(usize, usize)>,
    mut emit: impl FnMut(Record) -> io::Result<()>,
) -> io::Result<()> {
    use io::BufRead;
    use io::Read;
    let mut reader = io::BufReader::new(input);
    if reader.fill_buf()?.starts_with(&[0xef, 0xbb, 0xbf]) {
        reader.consume(3)
    }
    let mut bytes = reader.bytes().peekable();
    let mut row = Vec::new();
    let mut size = 0;
    while !row.is_empty() || bytes.peek().is_some() {
        if limits.is_some_and(|(_, columns)| row.len() >= columns) {
            return Err(io::Error::other("Colunas demais no CSV."));
        }
        let quoted = matches!(bytes.peek(), Some(Ok(b'"')));
        let mut value = Vec::new();
        if quoted {
            bytes.next();
            loop {
                let b = bytes.next().transpose()?.ok_or_else(invalid)?;
                if b == b'"' {
                    if !matches!(bytes.peek(), Some(Ok(b'"'))) {
                        break;
                    }
                    bytes.next();
                }
                size += 1;
                if limits.is_some_and(|(max, _)| size > max) {
                    return Err(io::Error::other("Registro CSV muito grande."));
                }
                value.push(b);
            }
        } else {
            while matches!(bytes.peek(),Some(Ok(b)) if *b!=separator && !matches!(*b,b'\r'|b'\n')) {
                let b = bytes.next().unwrap()?;
                if b == b'"' {
                    return Err(invalid());
                }
                size += 1;
                if limits.is_some_and(|(max, _)| size > max) {
                    return Err(io::Error::other("Registro CSV muito grande."));
                }
                value.push(b);
            }
        }
        row.push(if !quoted && value.is_empty() {
            None
        } else {
            Some(if windows {
                encoding_rs::WINDOWS_1252
                    .decode_without_bom_handling(&value)
                    .0
                    .into_owned()
            } else {
                String::from_utf8(value).map_err(|_| invalid())?
            })
        });
        match bytes.next().transpose()? {
            Some(b) if b == separator => continue,
            Some(b'\r') => {
                if matches!(bytes.peek(), Some(Ok(b'\n'))) {
                    bytes.next();
                }
            }
            None | Some(b'\n') => (),
            _ => return Err(invalid()),
        }
        emit(std::mem::take(&mut row))?;
        size = 0;
    }
    Ok(())
}

fn convert(mut input: impl io::Read, out: &mut File, format: Format) -> io::Result<()> {
    match format {
        Format::Csv => {
            io::copy(&mut input, out)?;
        }
        Format::Json => {
            let mut out = io::BufWriter::new(out);
            out.write_all(b"[")?;
            let mut keys = None;
            let mut first = true;
            records(input, b',', |row| {
                if let Some(names) = &keys {
                    if !first {
                        out.write_all(b",\n")?
                    }
                    first = false;
                    let object = std::iter::zip(names, row)
                        .map(|(k, v): (&String, _)| (k, v))
                        .collect::<std::collections::BTreeMap<_, _>>();
                    serde_json::to_writer(&mut out, &object)?;
                } else {
                    let mut used = std::collections::HashSet::new();
                    keys = Some(
                        row.into_iter()
                            .flatten()
                            .map(|name| {
                                let mut key = name.clone();
                                let mut n = 1;
                                while !used.insert(key.clone()) {
                                    n += 1;
                                    key = format!("{name}_{n}")
                                }
                                key
                            })
                            .collect::<Vec<String>>(),
                    );
                }
                Ok(())
            })?;
            out.write_all(b"]")?;
            out.flush()?;
        }
        Format::Xlsx => {
            let mut book = rust_xlsxwriter::Workbook::new();
            let sheet = book
                .add_worksheet_with_constant_memory()
                .map_err(io::Error::other)?;
            let mut r = 0;
            records(input, b',', |row| {
                if r >= 1048576 || row.len() > 16384 {
                    return Err(invalid());
                }
                for (i, cell) in row.into_iter().enumerate() {
                    if let Some(mut s) = cell {
                        if s.is_empty() {
                            s = r"\E".into()
                        } else if s.starts_with('\\') {
                            s.insert(0, '\\')
                        }
                        sheet.write_string(r, i as u16, s).map_err(|_| invalid())?;
                    } else {
                        sheet
                            .write_blank(r, i as u16, &rust_xlsxwriter::Format::new())
                            .map_err(|_| invalid())?;
                    }
                }
                r += 1;
                Ok(())
            })?;
            book.save_to_writer(out).map_err(io::Error::other)?;
        }
    }
    Ok(())
}

fn import(path: &Path) -> io::Result<Vec<Record>> {
    use calamine::{Data, Reader};
    if path.metadata()?.len() > 8 * 1024 * 1024 {
        return Err(invalid());
    }
    let mut rows = Vec::new();
    let mut size = 0;
    let mut add = |row: Record| {
        size += row
            .iter()
            .map(|v| 24 + v.as_ref().map_or(0, String::len))
            .sum::<usize>();
        if size > 8 * 1024 * 1024
            || rows.len() >= 201
            || row.len() > 1600
            || rows.first().is_some_and(|r: &Record| r.len() != row.len())
        {
            return Err(invalid());
        }
        rows.push(row);
        Ok(())
    };
    if path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("xlsx"))
    {
        let mut book: calamine::Xlsx<_> = calamine::open_workbook(path).map_err(|_| invalid())?;
        let sheet = book
            .worksheet_range_at(0)
            .ok_or_else(invalid)?
            .map_err(|_| invalid())?;
        for row in sheet.rows() {
            let mut cells = Vec::new();
            for v in row {
                cells.push(match v {
                    Data::Empty => None,
                    Data::Error(_) => return Err(invalid()),
                    Data::String(s) if s == r"\E" => Some(String::new()),
                    Data::String(s) if s.starts_with(r"\\") => Some(s[1..].into()),
                    _ => Some(v.to_string()),
                });
            }
            add(cells)?;
        }
    } else {
        records(File::open(path)?, b',', add)?
    }
    if rows.is_empty() {
        return Err(invalid());
    }
    Ok(rows)
}

#[tauri::command]
pub async fn import_rows(
    window: WebviewWindow,
    paste: Option<String>,
) -> Result<Option<Vec<Record>>, String> {
    if let Some(text) = paste {
        if text.len() > 8 * 1024 * 1024 {
            return Err(invalid().to_string());
        }
        let mut rows = vec![];
        records(text.as_bytes(), b'\t', |r| {
            if rows.len() >= 201
                || r.len() > 1600
                || rows
                    .first()
                    .is_some_and(|row: &Record| row.len() != r.len())
            {
                return Err(invalid());
            }
            rows.push(r);
            Ok(())
        })
        .map_err(|e| e.to_string())?;
        return Ok(Some(rows));
    }
    let (send, receive) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("CSV / Excel", &["csv", "xlsx"])
        .pick_file(move |file| {
            let _ = send.send(file);
        });
    let Some(file) = receive.await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || import(&path))
        .await
        .map_err(|e| e.to_string())?
        .map(Some)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_and_export_preserve_text() {
        let mut bytes = Vec::new();
        encode_record(&mut bytes, [Some("x"), Some("x"), Some("z"), Some("w")]);
        encode_record(
            &mut bytes,
            [Some("ação,\n\""), None, Some(""), Some("=1+1")],
        );
        let data = CsvResult::Memory(bytes);
        let dir = tempfile::tempdir().unwrap();
        for (file, format) in [("a.csv", Format::Csv), ("a.xlsx", Format::Xlsx)] {
            let path = dir.path().join(file);
            data.write_to(&path, format).unwrap();
            let rows = import(&path).unwrap();
            assert_eq!(
                rows[1],
                [
                    Some("ação,\n\"".into()),
                    None,
                    Some("".into()),
                    Some("=1+1".into())
                ]
            );
        }
        let path = dir.path().join("a.json");
        data.write_to(&path, Format::Json).unwrap();
        let json: serde_json::Value = serde_json::from_reader(File::open(path).unwrap()).unwrap();
        assert_eq!(
            json[0],
            serde_json::json!({"x":"ação,\n\"","x_2":null,"z":"","w":"=1+1"})
        );
        assert!(records(&b"\"broken"[..], b',', |_| Ok(())).is_err());
    }

    #[test]
    fn csv_preserves_separators_quotes_newlines_utf8_and_nulls() {
        let mut record = Vec::new();
        encode_record(
            &mut record,
            [
                Some("ação, exemplo"),
                Some("a\"b"),
                Some("primeira\r\nsegunda"),
                None,
                Some(""),
                Some(r"\."),
            ],
        );
        assert_eq!(
            std::str::from_utf8(&record).unwrap(),
            "\"ação, exemplo\",\"a\"\"b\",\"primeira\r\nsegunda\",,\"\",\"\\.\"\r\n"
        );
    }
}
