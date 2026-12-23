/**
 * Discovery: an endless supply of destinations nobody has picked by hand, and the
 * sights in the current view.
 *
 * Both run in the worker at low priority, so they never delay the picture.
 */

import type { Engine } from '../engine';
import type { Preview } from '../explore/preview';
import type { Spot } from '../explore/places';
import type { Nucleus } from '../explore/planner';
import type { Destination, Find } from '../explore/service';
import { coffset, type CPoint } from '../math/bigfixed';
import type { Pending } from '../worker/client';

export interface Offer {
  spot: Spot;
  preview: Preview;
}

/** A minibrot hidden in the current view. */
export interface Sight {
  find: Find;
  point: CPoint;
}

const STOCK = 6;
export const THUMB = { w: 240, h: 150 };

export class Discovery {
  readonly offers: Offer[] = [];
  sights: Sight[] = [];
  onOffers: (() => void) | null = null;
  onSights: (() => void) | null = null;

  private making: Pending<Destination | null> | null = null;
  private scanning: Pending<Find[]> | null = null;
  private restedSince = 0;
  private scanned = false;

  constructor(private readonly engine: Engine) {}

  /** Keep a few destinations in stock. Call this whenever the worker has time. */
  replenish(): void {
    if (this.making || this.offers.length >= STOCK) return;
    // Mostly within easy reach, now and then a long way down.
    const legs = 1 + Math.floor(Math.random() ** 1.5 * 5);
    const seed = Math.floor(Math.random() * 2 ** 31);
    const call = this.engine.compute.call('discover', { seed, legs, ...THUMB }, 1);
    this.making = call;
    call.promise.then((d) => {
      this.making = null;
      if (!d) return;
      const { center, radiusLog2, roll, nucleus, path, gateway, preview } = d;
      this.offers.push({ spot: { name: gateway, center, radiusLog2, roll, guide: nucleus, path }, preview });
      this.onOffers?.();
    }, () => { this.making = null; });
  }

  /** The next destination nobody has seen yet. */
  take(): Offer | null {
    const offer = this.offers.shift() ?? null;
    if (offer) this.onOffers?.();
    return offer;
  }

  /** Take a particular destination out of stock. */
  drop(offer: Offer): void {
    const i = this.offers.indexOf(offer);
    if (i >= 0) this.offers.splice(i, 1);
    this.onOffers?.();
  }

  /** Look for sights once the view has come to rest. */
  watch(now: number, resting: boolean): void {
    if (!resting) {
      this.restedSince = now;
      if (this.scanned || this.scanning) this.dismiss();
      return;
    }
    const { engine } = this;
    if (this.scanned || now - this.restedSince < 700 || engine.pyramid.lag > 0.5) return;
    this.scanned = true;
    const call = engine.compute.call('scan', { ...engine.sky(), limit: 5 }, 3);
    this.scanning = call;
    call.promise.then((finds) => {
      if (this.scanning !== call) return;
      this.scanning = null;
      this.sights = finds.map((find) => ({ find, point: coffset(find.center, find.at.x, find.at.y, find.at.e) }));
      this.onSights?.();
    }, () => {
      if (this.scanning === call) this.scanning = null;
    });
  }

  dismiss(): void {
    this.scanned = false;
    this.scanning?.cancel();
    this.scanning = null;
    if (this.sights.length > 0) {
      this.sights = [];
      this.onSights?.();
    }
  }

  /** Bring a sight to full precision, so that it can be flown to. */
  resolve(s: Sight): Promise<Nucleus | null> {
    return this.engine.compute.call('resolve', s.find, 8).promise.catch(() => null);
  }
}
