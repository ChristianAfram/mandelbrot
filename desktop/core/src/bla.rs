//! Streaming builder for the table of linear approximations. See src/math/bla.ts,
//! which explains the layout and the validity radii.

use crate::float::{exp2, log2};

const EPS_LOG2: f64 = -23.0;
const MIN_LEVEL: usize = 2;
/// Marks a slot that must never be taken.
const INVALID: f64 = -1e30;
const LEVELS: usize = 40;
const LOG2_REST: f64 = -5.0;

#[derive(Clone, Copy, Default)]
struct Block {
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    ae: i32,
    be: i32,
    /// log2 |A|, log2 |B|
    la: f64,
    lb: f64,
    /// log2 of the validity radii in δ and in δc
    lr: f64,
    lc: f64,
}

pub struct BlaBuilder {
    /// 8 floats per slot: A.re, A.im, B.re, B.im, expA, expB, log2 R, log2 RC.
    pub table: Vec<f32>,
    /// Number of slots in the finished prefix of the in-order layout.
    pub slots: usize,
    /// Number of steps pushed so far.
    pub steps: usize,
    pending: [Block; LEVELS],
    /// Share of the radius given to δ when merging; the rest is left for δc.
    theta: f64,
}

/// Math.min of JavaScript, which passes on what is not a number.
fn least(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// Scales (x, y)·2^e so that the larger component lies in [0.5, 1). False for zero.
fn normalize(x: &mut f64, y: &mut f64, e: &mut i32) -> bool {
    let mut m = x.abs().max(y.abs());
    if m == 0.0 {
        *e = 0;
        return false;
    }
    while m >= 1.0 {
        *x *= 0.5;
        *y *= 0.5;
        m *= 0.5;
        *e += 1;
    }
    while m < 0.5 {
        *x *= 2.0;
        *y *= 2.0;
        m *= 2.0;
        *e -= 1;
    }
    true
}

impl BlaBuilder {
    pub fn new() -> BlaBuilder {
        BlaBuilder {
            table: Vec::new(),
            slots: 0,
            steps: 0,
            pending: [Block::default(); LEVELS],
            theta: log2(31.0 / 32.0),
        }
    }

    /// Append the single step whose multiplier is A = 2Z, given as mantissa·2^e.
    pub fn push(&mut self, zx: f64, zy: f64, ze: i32) {
        let mut b = Block { ax: zx, ay: zy, ae: ze.wrapping_add(1), bx: 0.5, by: 0.0, be: 1, lb: 0.0, lc: f64::INFINITY, ..Block::default() };
        b.la = if normalize(&mut b.ax, &mut b.ay, &mut b.ae) {
            b.ae as f64 + 0.5 * log2(b.ax * b.ax + b.ay * b.ay)
        } else {
            f64::NEG_INFINITY
        };
        b.lr = b.la + EPS_LOG2;

        // Binary-counter merge: a block completes whenever its sibling exists.
        let mut index = self.steps;
        self.steps += 1;
        let mut level = 0;
        while index & 1 == 1 {
            // x is the earlier block, b the later one.
            let x = self.pending[level];
            let lr = least(x.lr, b.lr + self.theta - x.la);
            let lc = least(least(x.lc, b.lc), b.lr + LOG2_REST - x.lb);

            // B = Ay·Bx + By
            let mut tx = b.ax * x.bx - b.ay * x.by;
            let mut ty = b.ax * x.by + b.ay * x.bx;
            let mut te = b.ae + x.be;
            if tx == 0.0 && ty == 0.0 {
                (tx, ty, te) = (b.bx, b.by, b.be);
            } else {
                let d = te - b.be;
                if d >= 0 {
                    if d < 128 {
                        tx += b.bx * exp2(-d);
                        ty += b.by * exp2(-d);
                    }
                } else {
                    let s = if d > -128 { exp2(d) } else { 0.0 };
                    tx = tx * s + b.bx;
                    ty = ty * s + b.by;
                    te = b.be;
                }
            }
            // A = Ay·Ax
            let px = b.ax * x.ax - b.ay * x.ay;
            let py = b.ax * x.ay + b.ay * x.ax;
            (b.ax, b.ay, b.ae) = (px, py, b.ae + x.ae);
            b.la = if normalize(&mut b.ax, &mut b.ay, &mut b.ae) { b.la + x.la } else { f64::NEG_INFINITY };
            (b.bx, b.by, b.be) = (tx, ty, te);
            b.lb = if normalize(&mut b.bx, &mut b.by, &mut b.be) {
                b.be as f64 + 0.5 * log2(b.bx * b.bx + b.by * b.by)
            } else {
                f64::NEG_INFINITY
            };
            (b.lr, b.lc) = (lr, lc);

            level += 1;
            index >>= 1;
            if level >= MIN_LEVEL {
                self.store(level, index, &b);
            }
        }
        self.pending[level] = b;
    }

    fn store(&mut self, level: usize, index: usize, b: &Block) {
        let l = level - MIN_LEVEL;
        let slot = ((2 * index + 1) << l) - 1;
        if l == 0 {
            self.reserve(slot + 2);
        }
        let lr = if b.lr > INVALID { b.lr } else { INVALID };
        let lc = if b.lc < 1e30 { b.lc } else { 1e30 };
        self.table[slot * 8..slot * 8 + 8]
            .copy_from_slice(&[b.ax as f32, b.ay as f32, b.bx as f32, b.by as f32, b.ae as f32, b.be as f32, lr as f32, lc as f32]);
    }

    /// Slots below `slots` that were written after the first `steps` steps: a block of
    /// level L is completed by every 2^L-th step.
    pub fn completed(&self, steps: usize, slots: usize) -> Vec<u32> {
        let mut out = Vec::new();
        for level in MIN_LEVEL..LEVELS {
            if self.steps >> level == 0 {
                break;
            }
            for index in steps >> level..self.steps >> level {
                let slot = ((2 * index + 1) << (level - MIN_LEVEL)) - 1;
                if slot < slots {
                    out.push(slot as u32);
                }
            }
        }
        out
    }

    fn reserve(&mut self, slots: usize) {
        while self.table.len() < slots * 8 {
            self.table.extend_from_slice(&[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, INVALID as f32, 0.0]);
        }
        self.slots = self.slots.max(slots);
    }
}
