//! High-precision reference orbit Z₀ = 0, Z₁ = C, Z₂ = C² + C, … See src/math/orbit.ts.

use std::time::Instant;

use crate::bla::BlaBuilder;
use crate::int::Int;
use crate::narrow::{Narrow, ZERO_EXP};

/// Escape radius 2^10, squared.
const BAILOUT_SQ: f64 = 1048576.0;
pub const MAX_LENGTH: usize = 1 << 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum End {
    Open = 0,
    Escaped = 1,
    Periodic = 2,
    Limit = 3,
}

pub struct Orbit {
    /// Value n is (x[n] + i·y[n])·2^e[n], with e = 0 for ordinary entries.
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    pub e: Vec<i32>,
    pub end: End,
    pub bla: BlaBuilder,
    cr: Int,
    ci: Int,
    prec: usize,
    /// Exact period when C is a nucleus, else 0. The orbit then closes on itself.
    period: usize,
    zr: Int,
    zi: Int,
    /// Once |Z| > 4 the rest of the orbit is trivially well conditioned.
    loose: bool,
}

/// How much of an orbit a reader has received.
#[derive(Clone, Copy, Default)]
pub struct Cursor {
    pub entries: usize,
    slots: usize,
    steps: usize,
}

impl Orbit {
    /// The centre is given with `prec` fractional bits.
    pub fn new(cr: Int, ci: Int, prec: usize, period: usize) -> Orbit {
        let mut o = Orbit {
            x: Vec::new(),
            y: Vec::new(),
            e: Vec::new(),
            end: End::Open,
            bla: BlaBuilder::new(),
            cr,
            ci,
            prec,
            period,
            zr: Int::zero(),
            zi: Int::zero(),
            loose: false,
        };
        o.append(0.0, 0.0, ZERO_EXP);
        o
    }

    pub fn len(&self) -> usize {
        self.x.len()
    }

    pub fn is_empty(&self) -> bool {
        self.x.is_empty()
    }

    /// Iterate until `target` entries exist, the orbit ends, or the time is up.
    pub fn advance(&mut self, target: usize, deadline: Option<Instant>) {
        if self.end != End::Open {
            return;
        }
        let prec = self.prec;
        let goal = target.min(MAX_LENGTH);
        let mut z = Narrow::new(prec);
        let mut scratch = Vec::new();
        let (mut sum, mut difference, mut square, mut product) = (Int::zero(), Int::zero(), Int::zero(), Int::zero());
        while self.len() < goal {
            if self.loose {
                self.finish_escape();
                break;
            }
            if self.len() & 63 == 0 && deadline.is_some_and(|d| Instant::now() > d) {
                return;
            }
            sum.set_add(&self.zr, &self.zi);
            difference.set_sub(&self.zr, &self.zi);
            square.set_mul_shr(&sum, &difference, prec, &mut scratch);
            product.set_mul_shr(&self.zr, &self.zi, prec - 1, &mut scratch);
            self.zi.set_add(&product, &self.ci);
            self.zr.set_add(&square, &self.cr);

            if self.period > 0 && self.len() == self.period {
                // C is a nucleus: Z_p = 0 up to rounding of C itself.
                self.append(0.0, 0.0, ZERO_EXP);
                self.end = End::Periodic;
                break;
            }
            z.set(&self.zr, &self.zi);
            self.append(z.x, z.y, z.e);
            if z.e == 0 && z.x * z.x + z.y * z.y > 16.0 {
                self.loose = true;
            }
        }
        if self.end == End::Open && self.len() >= MAX_LENGTH {
            self.end = End::Limit;
        }
    }

    fn finish_escape(&mut self) {
        let (cx, cy) = (self.x[1], self.y[1]);
        let (mut zx, mut zy) = (self.x[self.len() - 1], self.y[self.len() - 1]);
        while zx * zx + zy * zy <= BAILOUT_SQ {
            let t = zx * zx - zy * zy + cx;
            zy = 2.0 * zx * zy + cy;
            zx = t;
            self.append(zx, zy, 0);
        }
        self.end = End::Escaped;
    }

    fn append(&mut self, x: f64, y: f64, e: i32) {
        // The step from the last entry to this one is complete; the first is never linear.
        if let Some(n) = self.len().checked_sub(1).filter(|&n| n > 0) {
            self.bla.push(self.x[n], self.y[n], self.e[n]);
        }
        self.x.push(x);
        self.y.push(y);
        self.e.push(e);
    }

    /// Whether there is nothing more to come up to `target` entries.
    pub fn reaches(&self, target: usize) -> bool {
        self.end != End::Open || self.len() >= target
    }

    /// Everything a reader has not seen yet, in the layout of `readChunk` in
    /// src/platform/native.ts: a header of eight 32-bit numbers, then the arrays.
    pub fn chunk(&self, seen: &mut Cursor, ms: f32) -> Vec<u8> {
        let (from, to) = (seen.entries, self.len());
        let (slot_from, slot_to) = (seen.slots, self.bla.slots);
        let late = self.bla.completed(seen.steps, slot_from);
        let mut out = Vec::with_capacity(32 + (to - from) * 16 + (slot_to - slot_from + late.len()) * 32 + late.len() * 4);
        for n in [from, to, slot_from, slot_to, late.len(), self.end as usize] {
            out.extend_from_slice(&(n as u32).to_le_bytes());
        }
        out.extend_from_slice(&ms.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        for n in from..to {
            for v in [self.x[n] as f32, self.y[n] as f32, self.e[n] as f32, 0.0] {
                out.extend_from_slice(&v.to_le_bytes());
            }
        }
        let mut put = |slots: &[f32]| slots.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        put(&self.bla.table[slot_from * 8..slot_to * 8]);
        for &s in &late {
            put(&self.bla.table[s as usize * 8..s as usize * 8 + 8]);
        }
        late.iter().for_each(|s| out.extend_from_slice(&s.to_le_bytes()));
        *seen = Cursor { entries: to, slots: slot_to, steps: self.bla.steps };
        out
    }

    /// The whole orbit in double precision with its table, for the planner. Header:
    /// length, slots, end, 0. Then x, y (f64), table (f32), e (i32).
    pub fn whole(&self) -> Vec<u8> {
        let table = &self.bla.table[..self.bla.slots * 8];
        let mut out = Vec::with_capacity(16 + self.len() * 20 + table.len() * 4);
        for n in [self.len(), self.bla.slots, self.end as usize, 0] {
            out.extend_from_slice(&(n as u32).to_le_bytes());
        }
        self.x.iter().chain(&self.y).for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        table.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        self.e.iter().for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
        out
    }
}
