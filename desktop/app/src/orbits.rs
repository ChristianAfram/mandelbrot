//! The native core, as seen from the page. The other end is src/platform/native.ts.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use deepcore::int::Int;
use deepcore::library::{self, Key, Library};
use serde::Serialize;
use tauri::async_runtime::spawn_blocking;
use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri::State;

type Shared<'a> = State<'a, Arc<Library>>;

/// Coordinates travel as hexadecimal integers in units of 2^-prec.
fn number(text: &str) -> Result<Int, String> {
    Int::from_hex(text).ok_or_else(|| "not a number".to_string())
}

fn key(re: &str, im: &str, prec: usize, period: usize) -> Result<Key, String> {
    Ok(Key { re: number(re)?, im: number(im)?, prec, period })
}

async fn heavy<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Stream a reference orbit, see `Library::stream`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn orbit(library: Shared, id: u32, re: &str, im: &str, prec: usize, period: usize, target: usize, chunks: Channel<InvokeResponseBody>) -> Result<(), String> {
    library.stream(id, key(re, im, prec, period)?, target, move |c| chunks.send(InvokeResponseBody::Raw(c)).is_ok());
    Ok(())
}

#[tauri::command]
pub fn extend(library: Shared, id: u32, target: usize) {
    library.extend(id, target);
}

#[tauri::command]
pub fn cancel(library: Shared, id: u32) {
    library.cancel(id);
}

/// An orbit in double precision, for planning.
#[tauri::command]
pub async fn whole(library: Shared<'_>, re: String, im: String, prec: usize, period: usize, length: usize) -> Result<Response, String> {
    let library = library.inner().clone();
    let key = key(&re, &im, prec, period)?;
    heavy(move || Response::new(library.whole(&key, length))).await
}

/// The loop of a Newton step. The answer reads "zr zi Dr Di De x y e".
#[tauri::command]
pub async fn arrive(re: String, im: String, prec: usize, period: u64, bits: usize, long: bool) -> Result<String, String> {
    let (re, im) = (number(&re)?, number(&im)?);
    heavy(move || {
        let a = deepcore::nucleus::arrive(&re, &im, period, prec, bits, long, &AtomicBool::new(false)).ok_or("interrupted")?;
        let d = &a.derivative;
        Ok(format!("{} {} {} {} {} {:?} {:?} {}", a.zr.to_hex(), a.zi.to_hex(), a.dr.to_hex(), a.di.to_hex(), a.de, d.x, d.y, d.e))
    })
    .await?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exact {
    escaped: bool,
    n: u32,
    nu: f64,
    /// Absent where there is no distance: JSON knows no infinity.
    log_de: Option<f64>,
}

/// Iterate points without any shortcut, on all cores.
#[tauri::command]
pub async fn verify(points: Vec<(String, String)>, prec: usize, max_iter: u32, budget_ms: u64) -> Result<Vec<Exact>, String> {
    let points = points.iter().map(|(re, im)| Ok((number(re)?, number(im)?))).collect::<Result<Vec<_>, String>>()?;
    heavy(move || {
        library::verify(&points, prec, max_iter, Duration::from_millis(budget_ms))
            .into_iter()
            .map(|r| Exact { escaped: r.escaped, n: r.n, nu: r.nu, log_de: r.log_de.is_finite().then_some(r.log_de) })
            .collect()
    })
    .await
}
