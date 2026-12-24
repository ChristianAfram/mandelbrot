/** A small collection of places worth seeing, from the edge of the set to far beyond 10^2000. */

import { restore, type Spot, type StoredSpot } from '../../explore/places';
import places from './places.json';

const pictures = import.meta.glob<string>('./*.webp', { eager: true, query: '?inline', import: 'default' });

interface Entry extends StoredSpot {
  /** Places without one are part of the atlas. */
  shelf?: 'wonders' | 'unreached';
  note?: string;
  wide?: number;
}

export interface Place {
  spot: Spot;
  /** Data URL. */
  picture: string | null;
  /** What sets it apart from all the others, in one sentence. */
  note: string | null;
  /** Half the width it needs, measured in radii. */
  wide: number;
}

/** Pictures are numbered like the places in the list. */
const shelf = (name?: Entry['shelf']): Place[] => (places as Entry[]).flatMap((p, i) => (p.shelf === name
  ? [{ spot: restore(p), picture: pictures[`./${i + 1}.webp`] ?? null, note: p.note ?? null, wide: p.wide ?? 1 }] : []));

/** Ordered by depth. */
export const ATLAS: readonly Place[] = shelf();

/** Ten places without an equal, each for a reason of its own. */
export const WONDERS: readonly Place[] = shelf('wonders');

/** Nobody had seen this one before it was found for this collection. */
export const UNREACHED: Place = shelf('unreached')[0]!;
