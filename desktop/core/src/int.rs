//! Arbitrary-precision integers with the semantics of JavaScript's BigInt.
//!
//! Only what the inner loops need, without allocations once the buffers have grown.
//! Shifts to the right round towards minus infinity, as they do in JavaScript, so that
//! every result is the same to the last bit no matter which side computes it.

use std::cmp::Ordering;

/// Sign and magnitude, least significant limb first. No leading zeros; zero is positive.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Int {
    neg: bool,
    mag: Vec<u64>,
}

fn trim(v: &mut Vec<u64>) {
    while v.last() == Some(&0) {
        v.pop();
    }
}

fn compare(a: &[u64], b: &[u64]) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.iter().rev().cmp(b.iter().rev()))
}

fn add_mag(out: &mut Vec<u64>, a: &[u64], b: &[u64]) {
    let (a, b) = if a.len() >= b.len() { (a, b) } else { (b, a) };
    out.clear();
    let mut carry = false;
    for (i, &x) in a.iter().enumerate() {
        let (s, p) = x.overflowing_add(if i < b.len() { b[i] } else { 0 });
        let (s, q) = s.overflowing_add(carry as u64);
        out.push(s);
        carry = p | q;
    }
    if carry {
        out.push(1);
    }
}

/// a − b for a ≥ b.
fn sub_mag(out: &mut Vec<u64>, a: &[u64], b: &[u64]) {
    out.clear();
    let mut borrow = false;
    for (i, &x) in a.iter().enumerate() {
        let (d, p) = x.overflowing_sub(if i < b.len() { b[i] } else { 0 });
        let (d, q) = d.overflowing_sub(borrow as u64);
        out.push(d);
        borrow = p | q;
    }
    trim(out);
}

/// Columns `low..` of the product, the first of them at t[0]. Whatever the columns
/// below would have carried over is missing.
fn columns(t: &mut Vec<u64>, a: &[u64], b: &[u64], low: usize) {
    let top = a.len() + b.len();
    t.clear();
    let mut acc: u128 = 0;
    for c in low..top - 1 {
        let from = c.saturating_sub(b.len() - 1);
        let to = c.min(a.len() - 1);
        let mut over = 0u64;
        for (&x, &y) in a[from..=to].iter().zip(b[c - to..=c - from].iter().rev()) {
            let (s, o) = acc.overflowing_add(x as u128 * y as u128);
            acc = s;
            over += o as u64;
        }
        t.push(acc as u64);
        acc = (acc >> 64) | ((over as u128) << 64);
    }
    t.push(acc as u64);
}

impl Int {
    pub fn zero() -> Int {
        Int::default()
    }

    pub fn is_zero(&self) -> bool {
        self.mag.is_empty()
    }

    /// 2^k
    pub fn power(k: usize) -> Int {
        let mut mag = vec![0; k / 64 + 1];
        mag[k / 64] = 1 << (k % 64);
        Int { neg: false, mag }
    }

    pub fn from_i128(v: i128) -> Int {
        let m = v.unsigned_abs();
        let mut mag = vec![m as u64, (m >> 64) as u64];
        trim(&mut mag);
        Int { neg: v < 0, mag }
    }

    /// Reads what BigInt.prototype.toString(16) writes.
    pub fn from_hex(text: &str) -> Option<Int> {
        let (neg, digits) = match text.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let mut mag = Vec::with_capacity(digits.len() / 16 + 1);
        for limb in digits.as_bytes().rchunks(16) {
            mag.push(u64::from_str_radix(std::str::from_utf8(limb).ok()?, 16).ok()?);
        }
        trim(&mut mag);
        Some(Int { neg: neg && !mag.is_empty(), mag })
    }

    pub fn to_hex(&self) -> String {
        use std::fmt::Write;
        let Some((top, rest)) = self.mag.split_last() else { return "0".into() };
        let mut out = String::with_capacity(self.mag.len() * 16 + 1);
        if self.neg {
            out.push('-');
        }
        write!(out, "{top:x}").unwrap();
        for limb in rest.iter().rev() {
            write!(out, "{limb:016x}").unwrap();
        }
        out
    }

    /// Number of significant bits of |v|, 0 for 0.
    pub fn bits(&self) -> usize {
        match self.mag.last() {
            Some(top) => self.mag.len() * 64 - top.leading_zeros() as usize,
            None => 0,
        }
    }

    fn combine(&mut self, a: &Int, b: &Int, flip: bool) {
        let negative = b.neg != flip;
        if a.neg == negative {
            add_mag(&mut self.mag, &a.mag, &b.mag);
            self.neg = a.neg && !self.mag.is_empty();
        } else {
            match compare(&a.mag, &b.mag) {
                Ordering::Equal => {
                    self.mag.clear();
                    self.neg = false;
                }
                Ordering::Greater => {
                    sub_mag(&mut self.mag, &a.mag, &b.mag);
                    self.neg = a.neg;
                }
                Ordering::Less => {
                    sub_mag(&mut self.mag, &b.mag, &a.mag);
                    self.neg = negative;
                }
            }
        }
    }

    /// self = a + b
    pub fn set_add(&mut self, a: &Int, b: &Int) {
        self.combine(a, b, false);
    }

    /// self = a − b
    pub fn set_sub(&mut self, a: &Int, b: &Int) {
        self.combine(a, b, true);
    }

    /// self = a · b
    pub fn set_mul(&mut self, a: &Int, b: &Int) {
        if a.is_zero() || b.is_zero() {
            self.mag.clear();
            self.neg = false;
            return;
        }
        columns(&mut self.mag, &a.mag, &b.mag, 0);
        trim(&mut self.mag);
        self.neg = a.neg != b.neg;
    }

    /// self = ⌊a · b / 2^k⌋. `t` is scratch space.
    ///
    /// The lower half of the product only matters if it carries all the way up, which
    /// two guard columns tell reliably. It is computed in that case alone.
    pub fn set_mul_shr(&mut self, a: &Int, b: &Int, k: usize, t: &mut Vec<u64>) {
        if a.is_zero() || b.is_zero() {
            self.mag.clear();
            self.neg = false;
            return;
        }
        let neg = a.neg != b.neg;
        let w = k / 64;
        if w > 2 && a.mag.len() + b.mag.len() > w {
            columns(t, &a.mag, &b.mag, w - 2);
            // The missing columns add less than w + 2 to this one.
            let guard = t[1];
            if guard < u64::MAX - (w as u64 + 2) && guard != 0 {
                self.set_shifted(&t[2..], k % 64, neg, true);
                return;
            }
        }
        columns(t, &a.mag, &b.mag, 0);
        let rest = t[..w.min(t.len())].iter().any(|&l| l != 0);
        self.set_shifted(t.get(w..).unwrap_or(&[]), k % 64, neg, rest);
    }

    /// ⌊±limbs / 2^r⌋, where `rest` tells whether anything non-zero lies below the limbs.
    fn set_shifted(&mut self, limbs: &[u64], r: usize, neg: bool, mut rest: bool) {
        self.mag.clear();
        if r == 0 {
            self.mag.extend_from_slice(limbs);
        } else if let Some(&first) = limbs.first() {
            rest |= first << (64 - r) != 0;
            for (i, &l) in limbs.iter().enumerate() {
                let above = limbs.get(i + 1).copied().unwrap_or(0);
                self.mag.push(l >> r | above << (64 - r));
            }
        }
        trim(&mut self.mag);
        if neg && rest {
            let mut done = false;
            for l in self.mag.iter_mut() {
                let (s, o) = l.overflowing_add(1);
                *l = s;
                if !o {
                    done = true;
                    break;
                }
            }
            if !done {
                self.mag.push(1);
            }
        }
        self.neg = neg && !self.mag.is_empty();
    }

    /// self = ⌊a / 2^k⌋
    pub fn set_shr(&mut self, a: &Int, k: usize) {
        let w = (k / 64).min(a.mag.len());
        let rest = a.mag[..w].iter().any(|&l| l != 0);
        self.set_shifted(&a.mag[w..], if w < k / 64 { 0 } else { k % 64 }, a.neg, rest);
    }

    /// self = a · 2^k
    pub fn set_shl(&mut self, a: &Int, k: usize) {
        self.mag.clear();
        self.neg = a.neg;
        if a.is_zero() {
            return;
        }
        let r = k % 64;
        self.mag.resize(k / 64, 0);
        if r == 0 {
            self.mag.extend_from_slice(&a.mag);
        } else {
            let mut below = 0;
            for &l in &a.mag {
                self.mag.push(l << r | below >> (64 - r));
                below = l;
            }
            self.mag.push(below >> (64 - r));
            trim(&mut self.mag);
        }
    }

    /// v · 2^k, rounding to nearest when bits are dropped.
    pub fn scaled(&self, k: isize) -> Int {
        let mut out = Int::zero();
        if k >= 0 {
            out.set_shl(self, k as usize);
        } else {
            let s = k.unsigned_abs();
            let mut half = Int::zero();
            half.set_add(self, &Int::power(s - 1));
            out.set_shr(&half, s);
        }
        out
    }

    /// ⌊v / 2^k⌋ as a double, rounded to nearest. The quotient must fit into 127 bits.
    pub fn shr_f64(&self, k: usize) -> f64 {
        let w = k / 64;
        let r = k % 64;
        let at = |i: usize| self.mag.get(i).copied().unwrap_or(0);
        let low = at(w) as u128 | (at(w + 1) as u128) << 64;
        let mut m = if r == 0 { low } else { low >> r | (at(w + 2) as u128) << (128 - r) };
        if self.neg {
            let rest = (r > 0 && at(w) << (64 - r) != 0) || self.mag[..w.min(self.mag.len())].iter().any(|&l| l != 0);
            m += rest as u128;
            -(m as f64)
        } else {
            m as f64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// xorshift64*, good enough to stir up carries.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
        }
        /// Numbers with long runs of ones and zeros, where carries go far.
        fn int(&mut self, limbs: usize) -> Int {
            let mut mag: Vec<u64> = (0..limbs)
                .map(|_| match self.next() % 5 {
                    0 => 0,
                    1 => u64::MAX,
                    2 => 1 << (self.next() % 64),
                    _ => self.next(),
                })
                .collect();
            trim(&mut mag);
            Int { neg: self.next() & 1 == 1 && !mag.is_empty(), mag }
        }
    }

    fn slow_floor(p: &Int, k: usize) -> Int {
        // q = p >> k by definition: the largest q with q·2^k ≤ p.
        let mut q = Int { neg: false, mag: p.mag.clone() };
        for _ in 0..k {
            let mut carry = 0;
            for l in q.mag.iter_mut().rev() {
                let next = *l & 1;
                *l = *l >> 1 | carry << 63;
                carry = next;
            }
        }
        trim(&mut q.mag);
        let mut back = Int::zero();
        back.set_shl(&q, k);
        if p.neg {
            q.neg = !q.mag.is_empty();
            if compare(&back.mag, &p.mag) != Ordering::Equal {
                let mut r = Int::zero();
                r.set_sub(&q, &Int::from_i128(1));
                return r;
            }
        }
        q
    }

    #[test]
    fn products_are_floored_exactly() {
        let mut rng = Rng(7);
        let mut t = Vec::new();
        for round in 0..20_000 {
            let (la, lb) = (1 + (rng.next() % 9) as usize, 1 + (rng.next() % 9) as usize);
            let (a, b) = (rng.int(la), rng.int(lb));
            let k = (rng.next() % 700) as usize;
            let (mut p, mut q) = (Int::zero(), Int::zero());
            p.set_mul(&a, &b);
            q.set_mul_shr(&a, &b, k, &mut t);
            assert_eq!(q, slow_floor(&p, k), "round {round}, shift {k}: {} · {}", a.to_hex(), b.to_hex());
            let mut s = Int::zero();
            s.set_shr(&p, k);
            assert_eq!(s, q);
        }
    }

    #[test]
    fn sums_and_products_obey_the_distributive_law() {
        let mut rng = Rng(11);
        for _ in 0..5_000 {
            let (a, b, c) = (rng.int(6), rng.int(5), rng.int(7));
            let (mut l, mut r, mut s, mut t) = (Int::zero(), Int::zero(), Int::zero(), Int::zero());
            s.set_add(&a, &b);
            l.set_mul(&s, &c);
            s.set_mul(&a, &c);
            t.set_mul(&b, &c);
            r.set_add(&s, &t);
            assert_eq!(l, r);
            s.set_sub(&l, &r);
            assert!(s.is_zero() && !s.neg);
        }
    }

    #[test]
    fn hexadecimal_round_trip() {
        let mut rng = Rng(3);
        for n in 0..200 {
            let a = rng.int(n % 12);
            assert_eq!(Int::from_hex(&a.to_hex()), Some(a));
        }
        assert_eq!(Int::from_hex("-0"), Some(Int::zero()));
        assert_eq!(Int::from_hex(""), None);
        assert_eq!(Int::from_hex("12g"), None);
    }

    #[test]
    fn doubles_are_rounded_like_in_javascript() {
        // ⌊−5 / 2⌋ = −3, and 2^53 + 1 is a tie that goes to the even neighbour.
        assert_eq!(Int::from_i128(-5).shr_f64(1), -3.0);
        assert_eq!(Int::from_i128((1 << 53) + 1).shr_f64(0), 9007199254740992.0);
        assert_eq!(Int::from_i128((1 << 53) + 3).shr_f64(0), 9007199254740996.0);
        assert_eq!(Int::from_i128(-1).shr_f64(300), -1.0);
        assert_eq!(Int::zero().shr_f64(3), 0.0);
    }
}
