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

use tauri::webview::PageLoadEvent;
use tauri::{Manager, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Hours of work should not end with a slip of the finger.
fn ask_before_closing(window: &Window) {
    let closing = window.clone();
    window
        .dialog()
        .message("A file is still being made. If you close the window now, it is lost.")
        .title("Infinite Mandelbrot")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Close and discard".into(), "Keep going".into()))
        .parent(window)
        .show(move |close| {
            if close {
                let _ = closing.destroy();
            }
        });
}

/// WebKitGTK 2.50 crashes its web process if the first thing to need GStreamer is a video
/// encoder, as happens when the page asks which formats it can make films in. Asking about
/// playback first starts GStreamer the proper way.
fn media<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let plugin = tauri::plugin::Builder::new("media");
    #[cfg(target_os = "linux")]
    let plugin = plugin.js_init_script("document.createElement('video').canPlayType('video/mp4');");
    plugin.build()
}

fn main() {
    let start = rescue::Start::begin();
    tauri::Builder::default()
        // Has to come first: a second start only brings the first window to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            app.state::<rescue::Start>().renew();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(media())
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
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.state::<files::Files>().busy() => {
                api.prevent_close();
                ask_before_closing(window);
            }
            WindowEvent::Destroyed => {
                window.state::<files::Files>().discard_all();
                window.state::<rescue::Start>().end();
            }
            _ => {}
        })
        // Nobody will ever finish the files of a page that has been left.
        .on_page_load(|webview, load| {
            if load.event() == PageLoadEvent::Started {
                webview.state::<files::Files>().discard_all();
            }
        })
        .run(tauri::generate_context!())
        .expect("the window could not be opened");
}
