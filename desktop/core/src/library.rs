//! Orbits shared by everyone who needs them: the renderer receives them as a stream,
//! the planner as a whole. Whoever comes second finds the work already done.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::escape::{escape_exact, Escape};
use crate::int::Int;
use crate::orbit::{Cursor, End, Orbit};

/// How long an orbit is worked on before others get a chance to look at it.
const SLICE: Duration = Duration::from_millis(8);
/// Orbits are forgotten, oldest first, beyond either of these.
const MAX_ORBITS: usize = 8;
const MAX_ENTRIES: usize = 6_000_000;

#[derive(Clone, PartialEq, Eq)]
pub struct Key {
    pub re: Int,
    pub im: Int,
    pub prec: usize,
    /// 0 unless the point is a nucleus.
    pub period: usize,
}

type Shared = Arc<Mutex<Orbit>>;

#[derive(Default)]
struct Stream {
    /// Entries wanted so far, and whether the reader has lost interest.
    wanted: Mutex<(usize, bool)>,
    changed: Condvar,
}

#[derive(Default)]
pub struct Library {
    orbits: Mutex<Vec<(Key, Shared)>>,
    streams: Mutex<HashMap<u32, Arc<Stream>>>,
}

impl Library {
    fn find(&self, key: &Key) -> Shared {
        let mut list = self.orbits.lock().unwrap();
        let hit = match list.iter().position(|(k, _)| k == key) {
            Some(i) => list.remove(i),
            None => (key.clone(), Arc::new(Mutex::new(Orbit::new(key.re.clone(), key.im.clone(), key.prec, key.period)))),
        };
        let orbit = hit.1.clone();
        list.insert(0, hit);
        let mut total = 0;
        let mut keep = 0;
        for (_, o) in list.iter() {
            // One that is being worked on right now is certainly still needed.
            total += o.try_lock().map_or(0, |o| o.len());
            if keep > 0 && (keep >= MAX_ORBITS || total > MAX_ENTRIES) {
                break;
            }
            keep += 1;
        }
        list.truncate(keep);
        orbit
    }

    /// The complete orbit of a nucleus, or at least `length` entries of any other.
    pub fn whole(&self, key: &Key, length: usize) -> Vec<u8> {
        let orbit = self.find(key);
        let target = if key.period > 0 { key.period + 1 } else { length };
        loop {
            let mut o = orbit.lock().unwrap();
            o.advance(target, Some(Instant::now() + SLICE));
            if o.reaches(target) {
                return o.whole();
            }
            drop(o);
            thread::yield_now();
        }
    }

    /// Hand out an orbit piece by piece, the first piece as early as possible. The stream
    /// pauses at `target` entries until it is extended, and ends with the orbit or when
    /// it is cancelled. `send` returns false if nobody listens any more.
    pub fn stream(self: &Arc<Self>, id: u32, key: Key, target: usize, send: impl Fn(Vec<u8>) -> bool + Send + 'static) {
        let stream = Arc::new(Stream { wanted: Mutex::new((target, false)), changed: Condvar::new() });
        self.streams.lock().unwrap().insert(id, stream.clone());
        let library = self.clone();
        thread::spawn(move || {
            let orbit = library.find(&key);
            let mut seen = Cursor::default();
            let mut ms = 0.0;
            loop {
                let (target, cancelled) = *stream.wanted.lock().unwrap();
                if cancelled {
                    break;
                }
                let start = Instant::now();
                let mut o = orbit.lock().unwrap();
                o.advance(target, Some(start + SLICE));
                ms += start.elapsed().as_secs_f32() * 1e3;
                let done = o.reaches(target);
                let fresh = o.len() - seen.entries;
                let ended = o.end != End::Open;
                let chunk = (fresh > 0 && (done || fresh >= 1024.max(seen.entries * 3 / 10))).then(|| o.chunk(&mut seen, std::mem::take(&mut ms)));
                drop(o);
                if chunk.is_some_and(|c| !send(c)) || ended {
                    break;
                }
                if done {
                    let mut wanted = stream.wanted.lock().unwrap();
                    while wanted.0 <= target && !wanted.1 {
                        wanted = stream.changed.wait(wanted).unwrap();
                    }
                } else {
                    thread::yield_now();
                }
            }
            library.streams.lock().unwrap().remove(&id);
        });
    }

    fn change(&self, id: u32, f: impl Fn(&mut (usize, bool))) {
        if let Some(s) = self.streams.lock().unwrap().get(&id) {
            f(&mut s.wanted.lock().unwrap());
            s.changed.notify_all();
        }
    }

    /// Make sure a stream will reach `target` entries.
    pub fn extend(&self, id: u32, target: usize) {
        self.change(id, |w| w.0 = w.0.max(target));
    }

    pub fn cancel(&self, id: u32) {
        self.change(id, |w| w.1 = true);
    }

    pub fn streams(&self) -> usize {
        self.streams.lock().unwrap().len()
    }
}

/// Iterate many points in plain arbitrary precision, on all cores. Points that have not
/// been started when the time is up are left out at the end.
pub fn verify(points: &[(Int, Int)], prec: usize, max_iter: u32, budget: Duration) -> Vec<Escape> {
    let next = AtomicUsize::new(0);
    let late = AtomicBool::new(false);
    let start = Instant::now();
    let results: Vec<Mutex<Option<Escape>>> = points.iter().map(|_| Mutex::new(None)).collect();
    thread::scope(|s| {
        for _ in 0..thread::available_parallelism().map_or(4, |n| n.get()).min(points.len()) {
            s.spawn(|| {
                while !late.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some((re, im)) = points.get(i) else { break };
                    *results[i].lock().unwrap() = Some(escape_exact(re, im, prec, max_iter));
                    late.fetch_or(start.elapsed() > budget, Ordering::Relaxed);
                }
            });
        }
    });
    results.into_iter().map_while(|r| r.into_inner().unwrap()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    /// −1.75488 + tiny, inside the period-3 minibrot, and a point outside of the set.
    fn key(re: f64, prec: usize, period: usize) -> Key {
        Key { re: Int::from_i128((re * 2f64.powi(60)) as i128).scaled(prec as isize - 60), im: Int::zero(), prec, period }
    }

    fn head(chunk: &[u8]) -> Vec<u32> {
        chunk[..24].chunks(4).map(|c| u32::from_le_bytes(c.try_into().unwrap())).collect()
    }

    #[test]
    fn a_stream_pauses_and_goes_on() {
        let library = Arc::new(Library::default());
        let (tx, rx) = channel();
        library.stream(1, key(-1.75487766624669, 256, 0), 5000, move |c| tx.send(c).is_ok());
        let mut have = 0;
        while have < 5000 {
            let c = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            let h = head(&c);
            assert_eq!(h[0], have);
            have = h[1];
            assert_eq!(h[5], End::Open as u32);
        }
        assert_eq!(have, 5000);
        assert!(rx.recv_timeout(Duration::from_millis(50)).is_err());
        library.extend(1, 6000);
        assert_eq!(head(&rx.recv_timeout(Duration::from_secs(5)).unwrap())[1], 6000);
        library.cancel(1);
        // The thread is gone, and with it the sender.
        assert!(matches!(rx.recv_timeout(Duration::from_secs(5)), Err(std::sync::mpsc::RecvTimeoutError::Disconnected)));
        assert_eq!(library.streams(), 0);
    }

    #[test]
    fn a_second_reader_gets_everything_at_once() {
        let library = Arc::new(Library::default());
        let k = key(0.5, 128, 0);
        let all = library.whole(&k, 100_000);
        let length = u32::from_le_bytes(all[..4].try_into().unwrap());
        assert!(length > 5 && length < 50);
        let (tx, rx) = channel();
        library.stream(7, k, 100_000, move |c| tx.send(c).is_ok());
        let h = head(&rx.recv_timeout(Duration::from_secs(5)).unwrap());
        assert_eq!((h[0], h[1], h[5]), (0, length, End::Escaped as u32));
    }

    #[test]
    fn many_points_at_once() {
        let points: Vec<_> = (0..50).map(|k| { let k = key(-2.2 + k as f64 * 0.05, 192, 0); (k.re, k.im) }).collect();
        let all = verify(&points, 192, 1000, Duration::from_secs(60));
        assert_eq!(all.len(), 50);
        // −2 … 0.25 belongs to the set.
        for (k, r) in all.iter().enumerate() {
            let x = -2.2 + k as f64 * 0.05;
            assert_eq!(r.escaped, !(-2.0001..=0.2501).contains(&x), "{x}");
        }
    }
}
