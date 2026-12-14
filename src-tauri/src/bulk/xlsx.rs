use super::Row;
use calamine::{Data, DataRef, Reader, SheetType, Xlsx};
use std::{
    fs::File,
    io::{self, BufReader},
};

pub(super) struct Workbook {
    book: Xlsx<BufReader<File>>,
    pub name: String,
    pub size: u64,
}

#[derive(Default)]
pub(super) struct Record {
    pub number: u64,
    pub fields: Row,
    pub errors: Vec<(usize, String)>,
}

fn value(cell: DataRef<'_>) -> String {
    match Data::from(cell) {
        // Match the escaping used by Saci's spreadsheet exporter.
        Data::String(s) if s == r"\E" => String::new(),
        Data::String(s) if s.starts_with(r"\\") => s[1..].into(),
        Data::DateTime(dt) if dt.is_duration() => format!("{} seconds", dt.as_f64() * 86400.0),
        Data::DateTime(dt) => {
            let (y, m, d, h, min, s, ms) = dt.to_ymd_hms_milli();
            let date = format!("{y:04}-{m:02}-{d:02}");
            let time = format!("{h:02}:{min:02}:{s:02}.{ms:03}");
            if dt.as_f64() >= 0.0 && dt.as_f64() < 1.0 {
                time
            } else if (h, min, s, ms) == (0, 0, 0, 0) {
                date
            } else {
                format!("{date} {time}")
            }
        }
        other => other.to_string(),
    }
}

impl Workbook {
    pub fn open(file: File) -> io::Result<Self> {
        let size = file.metadata()?.len();
        let book = Xlsx::new(BufReader::new(file)).map_err(io::Error::other)?;
        let name = book
            .sheets_metadata()
            .iter()
            .find(|s| s.typ == SheetType::WorkSheet)
            .ok_or_else(|| io::Error::other("Nenhuma planilha encontrada."))?
            .name
            .clone();
        Ok(Self { book, name, size })
    }

    // The workbook owns the shared string dictionary. Each pass reopens only the
    // worksheet XML and retains a single sparse row, never a rectangular Range.
    pub fn read(
        &mut self,
        mut emit: impl FnMut(Record, u64) -> io::Result<bool>,
    ) -> io::Result<()> {
        let mut cells = self
            .book
            .worksheet_cells_reader(&self.name)
            .map_err(io::Error::other)?;
        let last = u64::from(cells.dimensions().end.0) + 1;
        let mut row = Record::default();
        let mut size = 0;
        while let Some(cell) = cells
            .next_cell_with_formula_metadata()
            .map_err(io::Error::other)?
        {
            let number = u64::from(cell.pos.0) + 1;
            let col = cell.pos.1 as usize;
            if col >= 16384 || number > 1048576 || number < row.number {
                return Err(io::Error::other("Posição de célula XLSX inválida."));
            }
            if number != row.number {
                if !row.fields.is_empty() && !emit(std::mem::take(&mut row), last)? {
                    return Ok(());
                }
                row.number = number;
                size = 0;
            }
            let error = match &cell.value {
                DataRef::Empty if cell.formula.is_some() => {
                    Some("Fórmula sem resultado salvo".to_string())
                }
                DataRef::Empty => continue,
                DataRef::Error(e) => Some(e.to_string()),
                _ => None,
            };
            let text = if let Some(reason) = error {
                row.errors
                    .push((col, format!("Coluna {} do Excel · {reason}", col + 1)));
                reason
            } else {
                value(cell.value)
            };
            size += text.len();
            if size > super::MAX_RECORD {
                return Err(io::Error::other(format!("Linha {number} excede 32 MiB.")));
            }
            if row.fields.len() <= col {
                row.fields.resize(col + 1, None);
            }
            row.fields[col] = Some(text);
        }
        if !row.fields.is_empty() {
            emit(row, last)?;
        }
        Ok(())
    }

    pub fn preview(&mut self) -> io::Result<Vec<Row>> {
        let mut rows = Vec::new();
        let mut size = 0;
        self.read(|mut row, _| {
            for v in row.fields.iter_mut().flatten() {
                if v.len() > 256 {
                    *v = v.chars().take(128).collect();
                }
                size += v.len();
            }
            rows.push(row.fields);
            Ok(rows.len() < 6 && size < 65536)
        })?;
        let width = rows
            .iter()
            .map(Vec::len)
            .max()
            .ok_or_else(|| io::Error::other("Planilha vazia."))?;
        for row in &mut rows {
            row.resize(width, None);
        }
        Ok(rows)
    }
}
