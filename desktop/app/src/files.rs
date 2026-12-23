//! Films and pictures are written while they are being computed. Until they are
//! complete they carry a provisional name, so nobody mistakes half a film for a whole one.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::Mutex;
use std::thread::{self, JoinHandle};

use serde::Serialize;
use tauri::async_runtime::spawn_blocking;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// Pieces waiting for the disk before the computation has to wait as well.
const QUEUE: usize = 64;

/// The path itself if nothing is there yet, otherwise "film (2).mp4" and so on.
fn vacant(path: &Path) -> PathBuf {
    let mut free = path.to_path_buf();
    let mut n = 1;
    while free.exists() {
        n += 1;
        let mut name = path.file_stem().unwrap_or_default().to_os_string();
        name.push(format!(" ({n})"));
        if let Some(extension) = path.extension() {
            name.push(".");
            name.push(extension);
        }
        free.set_file_name(name);
    }
    free
}

fn name_of(path: &Path) -> String {
    path.file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

struct Output {
    path: PathBuf,
    part: PathBuf,
    pieces: SyncSender<Vec<u8>>,
    writer: JoinHandle<io::Result<()>>,
}

impl Output {
    fn create(path: PathBuf) -> io::Result<Output> {
        let mut name = path.file_name().map_or_else(OsString::new, OsString::from);
        name.push(".part");
        let part = path.with_file_name(name);
        let mut file = File::create(&part)?;
        let (pieces, incoming) = sync_channel::<Vec<u8>>(QUEUE);
        let writer = thread::spawn(move || {
            for piece in incoming {
                file.write_all(&piece)?;
            }
            file.sync_all()
        });
        Ok(Output { path, part, pieces, writer })
    }

    fn close(self) -> (PathBuf, PathBuf, io::Result<()>) {
        drop(self.pieces);
        let result = self.writer.join().unwrap_or_else(|_| Err(io::Error::other("the writer stopped")));
        (self.path, self.part, result)
    }

    /// Give the file its name. Should that belong to a file that cannot be replaced, for
    /// example because it is being played, the next free one will do: what took hours to
    /// compute is not thrown away for the sake of a name.
    fn finish(self) -> io::Result<PathBuf> {
        let (path, part, result) = self.close();
        if let Err(e) = result {
            let _ = fs::remove_file(part);
            return Err(e);
        }
        if fs::rename(&part, &path).is_ok() {
            return Ok(path);
        }
        let other = vacant(&path);
        match fs::rename(&part, &other) {
            Ok(()) => Ok(other),
            Err(e) => Err(io::Error::new(e.kind(), format!("{e}. The file is complete, but still called {}", part.display()))),
        }
    }

    fn discard(self) {
        let (_, part, _) = self.close();
        let _ = fs::remove_file(part);
    }
}

#[derive(Default)]
struct Shelf {
    last: u32,
    open: HashMap<u32, Output>,
    done: HashMap<u32, PathBuf>,
}

#[derive(Default)]
pub struct Files(Mutex<Shelf>);

impl Files {
    fn take(&self, id: u32) -> Result<Output, String> {
        self.0.lock().unwrap().open.remove(&id).ok_or_else(|| "this file is not open".to_string())
    }

    /// Whether something is being written.
    pub fn busy(&self) -> bool {
        !self.0.lock().unwrap().open.is_empty()
    }

    pub fn discard_all(&self) {
        let open = std::mem::take(&mut self.0.lock().unwrap().open);
        open.into_values().for_each(Output::discard);
    }
}

#[derive(Serialize)]
pub struct Saved {
    id: u32,
    name: String,
}

/// Ask where to save something. None if the user changed their mind.
#[tauri::command]
pub async fn save_as(app: AppHandle, window: WebviewWindow, files: State<'_, Files>, name: String, kind: String) -> Result<Option<Saved>, String> {
    let extension = name.rsplit_once('.').map_or_else(String::new, |(_, e)| e.to_string());
    let folders = app.path();
    let folder = if extension == "png" { folders.picture_dir() } else { folders.video_dir() };
    let mut dialog = app.dialog().file().set_parent(&window).set_file_name(&name).add_filter(kind, &[&extension]);
    if let Ok(folder) = folder.or_else(|_| folders.home_dir()) {
        dialog = dialog.set_directory(folder);
    }
    let Some(chosen) = spawn_blocking(move || dialog.blocking_save_file()).await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let mut path = chosen.into_path().map_err(|e| e.to_string())?;
    if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case(&extension)) {
        let mut full = path.into_os_string();
        full.push(".");
        full.push(&extension);
        // The dialog has only asked about the name without the extension.
        path = vacant(Path::new(&full));
    }
    files.create(path).map(Some)
}

impl Files {
    fn create(&self, path: PathBuf) -> Result<Saved, String> {
        let name = name_of(&path);
        let output = Output::create(path).map_err(|e| e.to_string())?;
        let mut shelf = self.0.lock().unwrap();
        shelf.last += 1;
        let id = shelf.last;
        shelf.open.insert(id, output);
        Ok(Saved { id, name })
    }
}

/// Append a piece. The body is raw, the file is named in the header.
#[tauri::command]
pub async fn write(request: Request<'_>, files: State<'_, Files>) -> Result<(), String> {
    let id = request.headers().get("file").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or("which file?")?;
    let piece = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(list) => numbers(list).ok_or("not a piece of a file")?,
    };
    let pieces = match files.0.lock().unwrap().open.get(&id) {
        Some(o) => o.pieces.clone(),
        None => return Err("this file is not open".into()),
    };
    let sent = match pieces.try_send(piece) {
        Ok(()) => true,
        // The disk is slower than the computation, which waits for this answer.
        Err(TrySendError::Full(piece)) => spawn_blocking(move || pieces.send(piece).is_ok()).await.unwrap_or(false),
        Err(TrySendError::Disconnected(_)) => false,
    };
    if sent {
        return Ok(());
    }
    // The writer has given up, most likely for lack of space.
    let (_, part, result) = files.take(id)?.close();
    let _ = fs::remove_file(part);
    Err(result.err().map_or_else(|| "the file could not be written".into(), |e| e.to_string()))
}

/// Where a webview does not support raw bodies, bytes arrive as a list of numbers.
fn numbers(list: &serde_json::Value) -> Option<Vec<u8>> {
    list.as_array()?.iter().map(|v| v.as_u64().map(|v| v as u8)).collect()
}

/// The file is complete. Returns the name that it got.
#[tauri::command]
pub async fn finish(files: State<'_, Files>, id: u32) -> Result<String, String> {
    let output = files.take(id)?;
    let path = spawn_blocking(move || output.finish()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    let name = name_of(&path);
    files.0.lock().unwrap().done.insert(id, path);
    Ok(name)
}

#[tauri::command]
pub async fn discard(files: State<'_, Files>, id: u32) -> Result<(), String> {
    let output = files.take(id)?;
    spawn_blocking(move || output.discard()).await.map_err(|e| e.to_string())
}

/// Show a finished file in the file manager.
#[tauri::command]
pub async fn reveal(files: State<'_, Files>, id: u32) -> Result<(), String> {
    let path = files.0.lock().unwrap().done.get(&id).cloned().ok_or("this file is not finished")?;
    spawn_blocking(move || tauri_plugin_opener::reveal_item_in_dir(path)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("infinite-mandelbrot-{}-{name}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_file_gets_its_name_when_it_is_complete() {
        let dir = folder("finish");
        let path = dir.join("film.mp4");
        fs::write(&path, "an older film").unwrap();
        let o = Output::create(path.clone()).unwrap();
        for k in 0..500u32 {
            o.pieces.send(vec![k as u8; 1000]).unwrap();
        }
        assert_eq!(fs::read(&path).unwrap(), b"an older film");
        assert_eq!(o.finish().unwrap(), path);
        let all = fs::read(&path).unwrap();
        assert_eq!(all.len(), 500_000);
        assert!(all.chunks(1000).enumerate().all(|(k, c)| c.iter().all(|&b| b == k as u8)));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_finished_file_survives_a_name_that_is_taken() {
        let dir = folder("taken");
        // No file can replace a folder, just as none can replace a film that is being played on Windows.
        let path = dir.join("film.mp4");
        fs::create_dir(&path).unwrap();
        fs::write(dir.join("film (2).mp4"), "another film").unwrap();
        let o = Output::create(path.clone()).unwrap();
        o.pieces.send(b"hours of work".to_vec()).unwrap();
        let saved = o.finish().unwrap();
        assert_eq!(name_of(&saved), "film (3).mp4");
        assert_eq!(fs::read(saved).unwrap(), b"hours of work");
        assert_eq!(fs::read(dir.join("film (2).mp4")).unwrap(), b"another film");
        assert_eq!(vacant(&dir.join("poster.png")), dir.join("poster.png"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_left_of_a_discarded_file() {
        let dir = folder("discard");
        let files = Files::default();
        let saved = files.create(dir.join("poster.png")).unwrap();
        assert_eq!((saved.id, saved.name.as_str()), (1, "poster.png"));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        assert!(files.busy());
        files.discard_all();
        assert!(!files.busy());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        assert!(files.take(1).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
