use std::{fs, io::ErrorKind, path::Path};

use serde::{de::DeserializeOwned, Serialize};
use tempfile::NamedTempFile;

pub(crate) fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match fs::read(path) {
        Ok(contents) => serde_json::from_slice(&contents)
            .map(Some)
            .map_err(|error| error.to_string()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn write_json<T: Serialize>(dir: &Path, file: &str, value: &T) -> Result<(), String> {
    write_atomic(dir, file, |temp| {
        serde_json::to_writer(temp, value).map_err(|e| e.to_string())
    })
}

pub(crate) fn write_atomic(
    dir: &Path,
    file: &str,
    write: impl FnOnce(&mut NamedTempFile) -> Result<(), String>,
) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let mut temp = NamedTempFile::new_in(dir).map_err(|error| error.to_string())?;
    write(&mut temp)?;
    temp.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    temp.persist(dir.join(file))
        .map_err(|error| error.error.to_string())?;
    Ok(())
}
