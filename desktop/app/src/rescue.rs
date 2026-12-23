//! Starting on Linux graphics drivers that do not get along with the web view.
//!
//! With some drivers the fastest way to bring pictures from the web view into the
//! window ends in an empty window or in a crash. There is no reliable way to tell in
//! advance. So every start leaves a note that is only settled once pictures have been
//! on the screen for a while; a start that finds an unsettled note takes a slower,
//! more compatible way, and the way that worked is kept from then on.

use std::sync::Mutex;

use tauri::State;

/// What to ask of the web view, from the fastest way to the most compatible one.
#[cfg(target_os = "linux")]
const WAYS: [Option<&str>; 3] = [None, Some("WEBKIT_DMABUF_RENDERER_FORCE_SHM"), Some("WEBKIT_DISABLE_DMABUF_RENDERER")];

#[derive(Default)]
pub struct Start {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    note: Option<note::Note>,
    settled: Mutex<bool>,
}

/// The window has shown pictures for a few seconds.
#[tauri::command]
pub fn alive(start: State<Start>) {
    start.end();
}

#[cfg(not(target_os = "linux"))]
mod note {
    pub struct Note;
}

#[cfg(not(target_os = "linux"))]
impl Start {
    pub fn begin() -> Start {
        Start::default()
    }

    pub fn end(&self) {
        *self.settled.lock().unwrap() = true;
    }

    pub fn renew(&self) {}
}

#[cfg(target_os = "linux")]
mod note {
    use std::fs;
    use std::path::PathBuf;

    /// The way taken by the last start, and whether it led anywhere.
    pub struct Note {
        pub file: PathBuf,
        pub way: usize,
    }

    impl Note {
        /// Another version of the application or of the driver deserves a fresh try.
        fn circumstances() -> String {
            let driver = fs::read_to_string("/sys/module/nvidia/version").unwrap_or_default();
            format!("{} {}", env!("CARGO_PKG_VERSION"), driver.trim())
        }

        pub fn read(file: PathBuf, ways: usize) -> Note {
            let text = fs::read_to_string(&file).unwrap_or_default();
            let mut lines = text.lines();
            let way = lines.next().and_then(|w| w.parse::<usize>().ok()).unwrap_or(0);
            let settled = lines.next() != Some("open");
            let same = lines.next().is_some_and(|c| c == Self::circumstances());
            let way = match (same, settled) {
                (false, _) => 0,
                (true, true) => way,
                (true, false) => way + 1,
            };
            Note { file, way: way.min(ways - 1) }
        }

        pub fn write(&self, settled: bool) {
            if let Some(dir) = self.file.parent() {
                let _ = fs::create_dir_all(dir);
            }
            let _ = fs::write(&self.file, format!("{}\n{}\n{}\n", self.way, if settled { "settled" } else { "open" }, Self::circumstances()));
        }
    }
}

#[cfg(target_os = "linux")]
impl Start {
    /// Must run before anything touches the web view, and before there are threads.
    pub fn begin() -> Start {
        use std::env;
        use std::path::PathBuf;
        // Somebody knows better.
        if WAYS.iter().flatten().any(|v| env::var_os(v).is_some()) {
            return Start::default();
        }
        let state = env::var_os("XDG_STATE_HOME").map(PathBuf::from).or_else(|| Some(PathBuf::from(env::var_os("HOME")?).join(".local/state")));
        let Some(state) = state else { return Start::default() };
        let note = note::Note::read(state.join("infinite-mandelbrot/start"), WAYS.len());
        if let Some(name) = WAYS[note.way] {
            env::set_var(name, "1");
        }
        note.write(false);
        Start { note: Some(note), settled: Mutex::new(false) }
    }

    /// Whatever ends orderly was not a failure of the graphics driver.
    pub fn end(&self) {
        let mut settled = self.settled.lock().unwrap();
        if !std::mem::replace(&mut *settled, true) {
            if let Some(note) = &self.note {
                note.write(true);
            }
        }
    }

    /// Somebody has started the application a second time. That start is over already, but
    /// it has left a note of its own, which would count as a failure.
    pub fn renew(&self) {
        let settled = self.settled.lock().unwrap();
        if let Some(note) = &self.note {
            note.write(*settled);
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::note::Note;
    use super::Start;
    use std::fs;
    use std::sync::Mutex;

    #[test]
    fn a_second_start_does_not_count_as_a_failure() {
        let dir = std::env::temp_dir().join(format!("infinite-mandelbrot-{}-second", std::process::id()));
        let file = dir.join("start");
        let read = || Note::read(file.clone(), 3);
        let first = Start { note: Some(read()), settled: Mutex::new(false) };
        first.end();
        // The second one notes that it has begun, and leaves at once.
        read().write(false);
        first.renew();
        assert_eq!(read().way, 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_failed_start_leads_to_the_next_way() {
        let dir = std::env::temp_dir().join(format!("infinite-mandelbrot-{}-start", std::process::id()));
        let file = dir.join("deeper/start");
        let read = || Note::read(file.clone(), 3);
        assert_eq!(read().way, 0);
        read().write(true);
        assert_eq!(read().way, 0);
        // Two starts in a row that never came to life.
        read().write(false);
        assert_eq!(read().way, 1);
        read().write(false);
        assert_eq!(read().way, 2);
        // The third one worked, and is what counts from now on.
        read().write(true);
        assert_eq!(read().way, 2);
        read().write(false);
        assert_eq!(read().way, 2);
        // After an update everything is open again.
        let text = fs::read_to_string(&file).unwrap().replace(env!("CARGO_PKG_VERSION"), "0.9.0");
        fs::write(&file, text).unwrap();
        assert_eq!(read().way, 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
