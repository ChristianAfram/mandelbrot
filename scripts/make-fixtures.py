#!/usr/bin/env python3
"""Independent ground truth for the unit tests.

Uses nothing but Python integers, so it shares no code (and no bugs) with the
TypeScript engine. Escape times are computed with 256 guard bits.
"""
import json, os, random

BAILOUT2 = 2 ** 20

def fx(s, p):
    neg = s.startswith('-')
    s = s.lstrip('-')
    a, _, b = s.partition('.')
    v = (int(a + b) << p) // 10 ** len(b)
    return -v if neg else v

def escape(cr, ci, p, limit):
    zr = zi = 0
    b = BAILOUT2 << p
    for n in range(1, limit + 1):
        zr, zi = ((zr * zr - zi * zi) >> p) + cr, ((2 * zr * zi) >> p) + ci
        if (zr * zr + zi * zi) >> p > b:
            return n
    return -1

def nucleus(cr, ci, p, period, steps=60):
    """Newton on z_period(c) = 0, everything (derivative too) in full precision."""
    for _ in range(steps):
        zr = zi = dr = di = 0
        for _ in range(period):
            dr, di = ((2 * (zr * dr - zi * di)) >> p) + (1 << p), (2 * (zr * di + zi * dr)) >> p
            zr, zi = ((zr * zr - zi * zi) >> p) + cr, ((2 * zr * zi) >> p) + ci
        den = (dr * dr + di * di) >> p
        qr = (zr * dr + zi * di) // den
        qi = (zi * dr - zr * di) // den
        cr -= qr
        ci -= qi
        if abs(qr) + abs(qi) < 4:
            break
    return cr, ci

def dec(v, p, digits):
    neg = v < 0
    v = abs(v)
    s = str((v * 10 ** digits + (1 << (p - 1))) >> p).rjust(digits + 1, '0')
    return ('-' if neg else '') + s[:-digits] + '.' + s[-digits:]

random.seed(20240229)
out = {'orbit': [], 'escape': [], 'nuclei': []}

# 1. Orbit values
p = 512
cr, ci = fx('-0.743643887037158704752191506114774', p), fx('0.131825904205311970493132056385139', p)
zr = zi = 0
for n in range(1, 201):
    zr, zi = ((zr * zr - zi * zi) >> p) + cr, ((2 * zr * zi) >> p) + ci
    if n in (1, 2, 3, 10, 50, 100, 150, 200):
        out['orbit'].append({'n': n, 're': dec(zr, p, 40), 'im': dec(zi, p, 40)})

# 2. Escape times around points at increasing depth
spots = [
    ('-0.743643887037158704752191506114774', '0.131825904205311970493132056385139'),
    ('-1.7490863748149414', '0'),
    ('0.2501', '0.0000152'),
    ('-0.10109636384562216103', '0.95628651080914191520'),
]
for re, im in spots:
    for depth in (0, 3, 8, 14, 20, 28):
        for _ in range(4):
            dx, dy = random.uniform(-1, 1), random.uniform(-1, 1)
            p = 256 + 128
            sc = 10 ** depth
            a = fx(re, p) + (int(dx * 2 ** 53) << (p - 53)) // sc
            b = fx(im, p) + (int(dy * 2 ** 53) << (p - 53)) // sc
            out['escape'].append({'re': dec(a, p, 100), 'im': dec(b, p, 100), 'n': escape(a, b, p, 20000)})

# 3. Nuclei
for re, im, period in [('-1.75', '0.0', 3), ('-0.12', '0.74', 3), ('-1.94', '0.0', 4), ('0.28', '0.53', 4), ('-1.0', '0.0', 2)]:
    p = 400
    a, b = nucleus(fx(re, p), fx(im, p), p, period)
    out['nuclei'].append({'period': period, 'seed': [re, im], 're': dec(a, p, 100), 'im': dec(b, p, 100)})

path = os.path.join(os.path.dirname(__file__), '..', 'tests', 'fixtures', 'ground-truth.json')
with open(path, 'w') as f:
    json.dump(out, f, indent=1)
print('wrote', os.path.normpath(path), {k: len(v) for k, v in out.items()})
