//! Infinite Mandelbrot as an application for Windows and Linux.
//!
//! The window shows the very same program as the web version. What it gains here is
//! the native core for everything that needs big integers, files that are written
//! while they are computed, and a window of its own.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod orbits;
mod rescue;

use std::sync::Arc;

use tauri::{Manager, WindowEvent};

fn main() {
    let start = rescue::Start::begin();
    tauri::Builder::default()
        // Has to come first: a second start only brings the first window to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(deepcore::library::Library::default()))
        .manage(files::Files::default())
        .manage(start)
        .invoke_handler(tauri::generate_handler![
            orbits::orbit,
            orbits::extend,
            orbits::cancel,
            orbits::whole,
            orbits::arrive,
            orbits::verify,
            files::save_as,
            files::write,
            files::finish,
            files::discard,
            files::reveal,
            rescue::alive,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                window.state::<files::Files>().discard_all();
                window.state::<rescue::Start>().end();
            }
        })
        .run(tauri::generate_context!())
        .expect("the window could not be opened");
}
