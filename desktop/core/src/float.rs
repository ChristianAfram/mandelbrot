//! Doubles with a separate exponent, and a logarithm that agrees with the browser's.

/// 2^k for −1022 ≤ k ≤ 1023
pub fn exp2(k: i32) -> f64 {
    debug_assert!((-1022..=1023).contains(&k));
    f64::from_bits(((k + 1023) as u64) << 52)
}

/// Binary exponent x such that 0.5 ≤ |v|·2^-x < 1, for finite non-zero v.
pub fn exponent_of(v: f64) -> i32 {
    let bits = ((v.to_bits() >> 52) & 0x7ff) as i32;
    if bits != 0 {
        bits - 1022
    } else if v == 0.0 {
        0
    } else {
        (((v * exp2(64)).to_bits() >> 52) & 0x7ff) as i32 - 1022 - 64
    }
}

/// m · 2^e with 0.5 ≤ |m| < 1, or m = 0.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FloatExp {
    pub m: f64,
    pub e: i32,
}

pub fn normalize(m: f64, e: i32) -> FloatExp {
    if m == 0.0 {
        return FloatExp { m: 0.0, e: 0 };
    }
    let x = exponent_of(m);
    // Two steps where a single factor would overflow; both are exact.
    let m = match x {
        1001.. => m * exp2(-1000) * exp2(1000 - x),
        ..=-1001 => m * exp2(1000) * exp2(-1000 - x),
        _ => m * exp2(-x),
    };
    FloatExp { m, e: e + x }
}

/// Base-2 logarithm after FreeBSD's e_log2.c, the version V8 uses for Math.log2.
///
/// ====================================================
/// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
///
/// Developed at SunPro, a Sun Microsystems, Inc. business.
/// Permission to use, copy, modify, and distribute this
/// software is freely granted, provided that this notice
/// is preserved.
/// ====================================================
pub fn log2(mut x: f64) -> f64 {
    const TWO54: f64 = 1.80143985094819840000e+16;
    const IVLN2HI: f64 = 1.44269504072144627571e+00;
    const IVLN2LO: f64 = 1.67517131648865118353e-10;
    const LG1: f64 = 6.666666666666735130e-01;
    const LG2: f64 = 3.999999999940941908e-01;
    const LG3: f64 = 2.857142874366239149e-01;
    const LG4: f64 = 2.222219843214978396e-01;
    const LG5: f64 = 1.818357216161805012e-01;
    const LG6: f64 = 1.531383769920937332e-01;
    const LG7: f64 = 1.479819860511658591e-01;

    let mut hx = (x.to_bits() >> 32) as i32;
    let lx = x.to_bits() as u32;
    let mut k = 0i32;
    if hx < 0x0010_0000 {
        if (hx & 0x7fff_ffff) as u32 | lx == 0 {
            return f64::NEG_INFINITY;
        }
        if hx < 0 {
            return f64::NAN;
        }
        k -= 54;
        x *= TWO54;
        hx = (x.to_bits() >> 32) as i32;
    }
    if hx >= 0x7ff0_0000 {
        return x + x;
    }
    if hx == 0x3ff0_0000 && lx == 0 {
        return 0.0;
    }
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let i = (hx + 0x95f64) & 0x10_0000;
    // Normalize x or x/2.
    x = f64::from_bits(((hx | (i ^ 0x3ff0_0000)) as u32 as u64) << 32 | (x.to_bits() & 0xffff_ffff));
    k += i >> 20;
    let y = k as f64;
    let f = x - 1.0;
    let hfsq = 0.5 * f * f;
    // k_log1p(f)
    let s = f / (2.0 + f);
    let z = s * s;
    let w = z * z;
    let t1 = w * (LG2 + w * (LG4 + w * LG6));
    let t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    let r = s * (hfsq + (t2 + t1));

    let hi = f64::from_bits((f - hfsq).to_bits() & 0xffff_ffff_0000_0000);
    let lo = (f - hi) - hfsq + r;
    let mut val_hi = hi * IVLN2HI;
    let mut val_lo = (lo + hi) * IVLN2LO + lo * IVLN2HI;
    let w = y + val_hi;
    val_lo += (y - w) + val_hi;
    val_hi = w;
    val_lo + val_hi
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logarithms() {
        for k in -1000..1000 {
            assert_eq!(log2(exp2(k)), k as f64);
        }
        for v in [3.0, 0.1, 1e-300, 7.5e200, 1.0000000001] {
            assert!((log2(v) - f64::log2(v)).abs() <= 4e-16 * f64::log2(v).abs());
        }
        assert_eq!(log2(0.0), f64::NEG_INFINITY);
    }

    #[test]
    fn normal_form() {
        for v in [1.0, -3.7, 1e308, 5e-324, -1e-310] {
            let f = normalize(v, 5);
            assert!((0.5..1.0).contains(&f.m.abs()));
            let half = (f.e - 5) / 2;
            assert_eq!(f.m * exp2(half) * exp2(f.e - 5 - half), v);
        }
    }
}
