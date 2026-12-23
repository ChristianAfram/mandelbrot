//! Following an arbitrary-precision orbit in double precision. See src/math/narrow.ts.

use crate::float::{exp2, exponent_of, log2, normalize, FloatExp};
use crate::int::Int;

/// Orbit values smaller than this are stored as mantissa and exponent.
const TINY_LOG2: i32 = -48;
/// Exponent marking an exact zero.
pub const ZERO_EXP: i32 = -(1 << 29);

const TOP: usize = 62;
/// Down to here the truncated value still has all 53 bits of a double.
const PLAIN: f64 = 1.0 / 512.0;
/// An orbit this far out never comes back: 2^64.
const GONE: f64 = 18446744073709551616.0;

/// Fixed point with `prec` fractional bits to mantissa and exponent.
pub fn float_exp(v: &Int, prec: usize) -> FloatExp {
    let bits = v.bits();
    if bits <= 60 {
        normalize(v.shr_f64(0), -(prec as i32))
    } else {
        normalize(v.shr_f64(bits - 60), (bits - 60) as i32 - prec as i32)
    }
}

/// An iterate as (x + iy)·2^e, with e = 0 unless it is tiny.
pub struct Narrow {
    pub x: f64,
    pub y: f64,
    pub e: i32,
    prec: usize,
}

impl Narrow {
    pub fn new(prec: usize) -> Narrow {
        assert!(prec > TOP);
        Narrow { x: 0.0, y: 0.0, e: ZERO_EXP, prec }
    }

    pub fn set(&mut self, zr: &Int, zi: &Int) {
        let scale = exp2(-(TOP as i32));
        let x = zr.shr_f64(self.prec - TOP) * scale;
        let y = zi.shr_f64(self.prec - TOP) * scale;
        if x.abs() >= PLAIN || y.abs() >= PLAIN {
            (self.x, self.y, self.e) = (x, y, 0);
            return;
        }
        let a = float_exp(zr, self.prec);
        let b = float_exp(zi, self.prec);
        let top = match (a.m == 0.0, b.m == 0.0) {
            (true, true) => {
                (self.x, self.y, self.e) = (0.0, 0.0, ZERO_EXP);
                return;
            }
            (true, false) => b.e,
            (false, true) => a.e,
            (false, false) => a.e.max(b.e),
        };
        let e = if top > TINY_LOG2 { 0 } else { top };
        let at = |f: FloatExp| if f.m == 0.0 || e - f.e > 1000 { 0.0 } else { f.m * exp2(f.e - e) };
        (self.x, self.y, self.e) = (at(a), at(b), e);
    }

    /// The orbit has escaped for good. From here on its digits would double with every step.
    pub fn gone(&self) -> bool {
        self.x.abs() + self.y.abs() > GONE
    }
}

/// dz/dc along an orbit, (x + iy)·2^e.
#[derive(Default)]
pub struct Derivative {
    pub x: f64,
    pub y: f64,
    pub e: i32,
}

impl Derivative {
    /// D ← 2zD + 1 for z = (zx + i·zy)·2^ze, the iterate before the step.
    pub fn step(&mut self, zx: f64, zy: f64, ze: i32) {
        let mut e = self.e + ze;
        let mut x = 2.0 * (zx * self.x - zy * self.y);
        let mut y = 2.0 * (zx * self.y + zy * self.x);
        if e < -900 || (x == 0.0 && y == 0.0) {
            // The product has vanished next to the 1.
            (x, y, e) = (1.0, 0.0, 0);
        } else if e < 1000 {
            x += exp2(-e);
        }
        let a = x.abs().max(y.abs());
        if a > 1e60 || a < 1e-60 {
            let k = exponent_of(a);
            x *= exp2(-k);
            y *= exp2(-k);
            e += k;
        }
        (self.x, self.y, self.e) = (x, y, e);
    }

    /// log2 |D|
    pub fn log2(&self) -> f64 {
        if self.x == 0.0 && self.y == 0.0 {
            f64::NEG_INFINITY
        } else {
            self.e as f64 + 0.5 * log2(self.x * self.x + self.y * self.y)
        }
    }

    /// Exponent of the larger component.
    pub fn exponent(&self) -> i32 {
        exponent_of(self.x.abs().max(self.y.abs()))
    }
}
