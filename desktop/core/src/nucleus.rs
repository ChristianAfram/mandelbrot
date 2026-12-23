//! The loop of a Newton step towards a nucleus. See `newtonStep` in src/math/nucleus.ts,
//! which also does the one division at the end.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::float::exponent_of;
use crate::int::Int;
use crate::narrow::{Derivative, Narrow};

/// Where the orbit of c stands after `period` steps.
pub struct Arrival {
    pub zr: Int,
    pub zi: Int,
    /// z′ = (dr + i·di)·2^(de − bits), if it was followed in high precision.
    pub dr: Int,
    pub di: Int,
    pub de: i32,
    pub derivative: Derivative,
}

/// Follow z and z′ over one period with `prec` fractional bits for z and, if `long`
/// is set, `bits` significant bits for z′. None if `stop` was raised on the way.
pub fn arrive(cr: &Int, ci: &Int, period: u64, prec: usize, bits: usize, long: bool, stop: &AtomicBool) -> Option<Arrival> {
    let mut z = Narrow::new(prec);
    let mut d = Derivative::default();
    let (mut zr, mut zi, mut dr, mut di, mut de) = (Int::zero(), Int::zero(), Int::zero(), Int::zero(), 0i32);
    let mut t = Vec::new();
    let [mut a, mut b, mut s, mut p, mut q, mut k] = [(); 6].map(|_| Int::zero());
    for n in 1..=period {
        if n & 63 == 0 && stop.load(Ordering::Relaxed) {
            return None;
        }
        d.step(z.x, z.y, z.e);
        if long {
            let after = d.e + d.exponent();
            let tiny = if z.x == 0.0 && z.y == 0.0 { 0 } else { z.e + exponent_of(z.x.abs().max(z.y.abs())) };
            let cut = (prec as i64 - bits as i64 + tiny as i64).max(0);
            a.set_shr(&zr, cut as usize);
            b.set_shr(&zi, cut as usize);
            let down = prec as i64 - cut - de as i64 + after as i64 - 1;
            // Three products instead of four.
            s.set_add(&a, &b);
            k.set_mul(&dr, &s);
            s.set_add(&dr, &di);
            p.set_mul(&b, &s);
            s.set_sub(&di, &dr);
            q.set_mul(&a, &s);
            s.set_sub(&k, &p);
            p.set_add(&k, &q);
            if down >= 0 {
                dr.set_shr(&s, down as usize);
                di.set_shr(&p, down as usize);
            } else {
                dr.set_shl(&s, -down as usize);
                di.set_shl(&p, -down as usize);
            }
            if after as i64 <= bits as i64 {
                s.set_add(&dr, &Int::power((bits as i64 - after as i64) as usize));
                std::mem::swap(&mut dr, &mut s);
            }
            de = after;
        }
        a.set_add(&zr, &zi);
        b.set_sub(&zr, &zi);
        p.set_mul_shr(&a, &b, prec, &mut t);
        q.set_mul_shr(&zr, &zi, prec - 1, &mut t);
        zi.set_add(&q, ci);
        zr.set_add(&p, cr);
        z.set(&zr, &zi);
    }
    Some(Arrival { zr, zi, dr, di, de, derivative: d })
}
