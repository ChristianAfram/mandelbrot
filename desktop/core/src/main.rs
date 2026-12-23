//! The loops on their own, for tests and measurements: one request per line on the
//! standard input, one answer each on the standard output, preceded by its length.
//!
//!   chunks <re> <im> <prec> <period> <target> <step>   the orbit as it is streamed to the GPU
//!   whole  <re> <im> <prec> <period> <target>          the orbit as the planner gets it
//!   arrive <re> <im> <period> <prec> <bits> <long>     the loop of a Newton step
//!   escape <re> <im> <prec> <maxIter>                  exact iteration
//!   log2   <bits of a double in hex>…                  logarithms, the same way
//!   time   <prec> <steps>                              microseconds per step of an orbit
//!
//! Coordinates are hexadecimal integers in units of 2^-prec.

use std::io::{BufRead, Write};
use std::time::Instant;

use deepcore::{escape::escape_exact, float::log2, int::Int, nucleus::arrive, orbit::{Cursor, Orbit}};

fn answer(line: &str) -> Option<Vec<Vec<u8>>> {
    let mut words = line.split_whitespace();
    let name = words.next()?;
    if name == "log2" {
        return Some(vec![words.map(|w| u64::from_str_radix(w, 16).map(|b| log2(f64::from_bits(b)).to_le_bytes())).collect::<Result<Vec<_>, _>>().ok()?.concat()]);
    }
    if name == "time" {
        let prec: usize = words.next()?.parse().ok()?;
        let steps: usize = words.next()?.parse().ok()?;
        let one = Int::power(prec);
        let mut c = Int::zero();
        c.set_mul_shr(&Int::from_i128(-7517446), &one, 22, &mut Vec::new());
        let mut o = Orbit::new(c, Int::from_i128(1 << 40), prec, 0);
        let start = Instant::now();
        o.advance(steps, None);
        return Some(vec![format!("{}", start.elapsed().as_secs_f64() * 1e6 / o.len() as f64).into_bytes()]);
    }
    let (re, im) = (Int::from_hex(words.next()?)?, Int::from_hex(words.next()?)?);
    let n = words.map(str::parse).collect::<Result<Vec<usize>, _>>().ok()?;
    match (name, n.as_slice()) {
        ("chunks", &[prec, period, target, step]) => {
            let mut o = Orbit::new(re, im, prec, period);
            let (mut out, mut seen) = (Vec::new(), Cursor::default());
            while !o.reaches(target) {
                o.advance(target.min(o.len() + step), None);
                out.push(o.chunk(&mut seen, 0.0));
            }
            Some(out)
        }
        ("whole", &[prec, period, target]) => {
            let mut o = Orbit::new(re, im, prec, period);
            o.advance(target, None);
            Some(vec![o.whole()])
        }
        ("arrive", &[period, prec, bits, long]) => {
            let Some(a) = arrive(&re, &im, period as u64, prec, bits, long != 0) else {
                return Some(vec![b"gone".to_vec()]);
            };
            let d = &a.derivative;
            Some(vec![format!("{} {} {} {} {} {:?} {:?} {}", a.zr.to_hex(), a.zi.to_hex(), a.dr.to_hex(), a.di.to_hex(), a.de, d.x, d.y, d.e).into_bytes()])
        }
        ("escape", &[prec, max]) => {
            let r = escape_exact(&re, &im, prec, max as u32);
            Some(vec![format!("{} {} {:?} {:?}", r.escaped, r.n, r.nu, r.log_de).into_bytes()])
        }
        _ => None,
    }
}

fn main() {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Some(parts) = answer(&line.unwrap()) else {
            eprintln!("not understood");
            std::process::exit(2);
        };
        out.write_all(&(parts.len() as u32).to_le_bytes()).unwrap();
        for p in parts {
            out.write_all(&(p.len() as u32).to_le_bytes()).unwrap();
            out.write_all(&p).unwrap();
        }
        out.flush().unwrap();
    }
}
