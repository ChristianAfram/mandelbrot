/** A small collection of places worth seeing, from the edge of the set to far beyond 10^1000. */

import { restore, type Spot, type StoredSpot } from '../../explore/places';
import places from './places.json';

const pictures = import.meta.glob<string>('./*.webp', { eager: true, query: '?inline', import: 'default' });

export interface AtlasPlace {
  spot: Spot;
  /** Data URL. */
  picture: string | null;
}

export const ATLAS: readonly AtlasPlace[] = (places as StoredSpot[]).map((p, i) => ({
  spot: restore(p), picture: pictures[`./${i + 1}.webp`] ?? null,
}));
