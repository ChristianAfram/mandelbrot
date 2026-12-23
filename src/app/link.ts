/**
 * A view as a link: everything needed to stand at the same spot, in the fragment of
 * the page's address, which no server ever gets to see.
 *
 *   #m1~bits~re~im~radius~roll~palette~name
 *
 * The coordinates are the big integers themselves in base64url, so nothing is lost
 * to rounding and even 10^1000 stays a link of a couple of kilobytes.
 */

import type { CPoint } from '../math/bigfixed';

export interface SharedView {
  center: CPoint;
  /** log2 of half the shorter side of the view. */
  radiusLog2: number;
  roll: number;
  palette: string;
  name: string;
}

const MARK = 'm1';
/** Deeper than anything the explorer accepts, and still not enough to choke on. */
const MAX_BITS = 1 << 21;
const MAX_NAME = 80;

/** Base64url of a signed integer, with the sign folded into the lowest bit. */
function pack(v: bigint): string {
  let hex = (v < 0n ? ((-v) << 1n) - 1n : v << 1n).toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  let bytes = '';
  for (let i = 0; i < hex.length; i += 2) bytes += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return btoa(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function unpack(text: string): bigint | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const bytes = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const hex: string[] = [];
  for (let i = 0; i < bytes.length; i++) hex.push(bytes.charCodeAt(i).toString(16).padStart(2, '0'));
  const folded = BigInt(`0x${hex.join('')}`);
  return folded & 1n ? -((folded + 1n) >> 1n) : folded >> 1n;
}

/** A number written the one way JavaScript writes it, or nothing. */
function number(text: string): number | null {
  const v = Number(text);
  return Number.isFinite(v) && String(v) === text ? v : null;
}

/** Also what chat programs like to cut off the end of an address. */
const escapeName = (name: string): string => encodeURIComponent(name.slice(0, MAX_NAME).replace(/\p{Surrogate}/gu, '\uFFFD')).replace(/[!'()*.~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The fragment of a link to a view, with its "#". */
export function encodeLink({ center, radiusLog2, roll, palette, name }: SharedView): string {
  return `#${[MARK, center.prec, pack(center.re), pack(center.im), radiusLog2, roll, palette, escapeName(name)].join('~')}`;
}

/** Whether a text is meant to be a link rather than coordinates, whole or not. */
export const looksLikeLink = (text: string): boolean => /^\s*(https?:|file:|#)|#m\d+~/i.test(text);

/** Reads a whole link or just its fragment. Anything damaged gives null. */
export function decodeLink(text: string): SharedView | null {
  const trimmed = text.trim();
  const fields = trimmed.slice(trimmed.indexOf('#') + 1).split('~');
  if (fields.length !== 8 || fields[0] !== MARK) return null;
  const [, bits, x, y, r, turn, palette, label] = fields as [string, string, string, string, string, string, string, string];
  const prec = number(bits);
  if (prec === null || !Number.isInteger(prec) || prec < 1 || prec > MAX_BITS) return null;
  // Longer than a coordinate of this precision can be is not one.
  const longest = Math.ceil((prec + 8) / 6) + 2;
  if (x.length > longest || y.length > longest) return null;
  const re = unpack(x);
  const im = unpack(y);
  const radiusLog2 = number(r);
  const roll = number(turn);
  if (re === null || im === null || radiusLog2 === null || roll === null) return null;
  const limit = 4n << BigInt(prec);
  if (re > limit || re < -limit || im > limit || im < -limit) return null;
  // A view cannot be finer than the digits of its centre.
  if (radiusLog2 > 8 || radiusLog2 < -prec) return null;
  if (!/^[a-z0-9-]{1,32}$/.test(palette)) return null;
  let name: string;
  try {
    name = decodeURIComponent(label);
  } catch {
    return null;
  }
  if (name.length > MAX_NAME) return null;
  return { center: { re, im, prec }, radiusLog2, roll, palette, name };
}
