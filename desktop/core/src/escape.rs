//! Plain arbitrary-precision iteration of one point: no perturbation, no shortcuts.
//! See `escapeExact` in src/math/escape.ts.

use crate::float::{exp2, log2};
use crate::int::Int;
use crate::narrow::{float_exp, Derivative, Narrow};

const BAILOUT_LOG2: f64 = 10.0;
const BAILOUT_SQ: f64 = 1048576.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Escape {
    pub escaped: bool,
    pub n: u32,
    /// Smooth iteration count.
    pub nu: f64,
    /// log2 of the distance estimate in absolute units.
    pub log_de: f64,
}

fn to_f64(v: &Int, prec: usize) -> f64 {
    let f = float_exp(v, prec);
    if f.m == 0.0 || f.e < -1000 {
        0.0
    } else {
        f.m * exp2(f.e)
    }
}

pub fn escape_exact(cr: &Int, ci: &Int, prec: usize, max_iter: u32) -> Escape {
    let mut z = Narrow::new(prec);
    let mut d = Derivative::default();
    let mut t = Vec::new();
    let [mut zr, mut zi, mut r2, mut i2, mut p, mut q] = [(); 6].map(|_| Int::zero());
    let mut n = 0;
    while n < max_iter && z.x * z.x + z.y * z.y <= 4.0 {
        d.step(z.x, z.y, z.e);
        r2.set_mul_shr(&zr, &zr, prec, &mut t);
        i2.set_mul_shr(&zi, &zi, prec, &mut t);
        p.set_mul_shr(&zr, &zi, prec - 1, &mut t);
        zi.set_add(&p, ci);
        q.set_sub(&r2, &i2);
        zr.set_add(&q, cr);
        z.set(&zr, &zi);
        n += 1;
    }
    let (mut x, mut y) = (z.x, z.y);
    if x * x + y * y <= 4.0 {
        return Escape { escaped: false, n, nu: n as f64, log_de: f64::NEG_INFINITY };
    }
    // Beyond radius 2 the orbit is monotone and doubles are plenty.
    let (cx, cy) = (to_f64(cr, prec), to_f64(ci, prec));
    while x * x + y * y <= BAILOUT_SQ {
        d.step(x, y, 0);
        let u = x * x - y * y + cx;
        y = 2.0 * x * y + cy;
        x = u;
        n += 1;
    }
    let r2 = x * x + y * y;
    let log_r = 0.5 * log2(r2);
    let nu = (n + 1) as f64 - log2(log_r / BAILOUT_LOG2);
    Escape { escaped: true, n, nu, log_de: log_r + log2(log_r * std::f64::consts::LN_2) - d.log2() }
}
