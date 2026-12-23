/** The way of the camera through a film: at rest, up to speed, steady for as long as it takes, and to rest again. */

import type { Place } from '../view/camera';
import { Flight } from '../view/flight';

/** Seconds of standstill, and of gaining and losing speed. */
const START = { rest: 0.4, ramp: 1.4 };
const END = { rest: 1.6, ramp: 2.2 };

/** ∫ of a smooth step from 0 to 1 over 0..1. */
const ramp = (x: number): number => x * x * x * (1 - x / 2);

export class Course {
  /** Length of the film in seconds. */
  readonly duration: number;
  private readonly flight: Flight;
  /** Octaves per second once at speed. */
  private readonly speed: number;
  private readonly steady: number;

  /**
   * @param top     the wide view, usually home
   * @param bottom  the view with all the detail
   * @param span    log2 of the longer side of the picture, in units of the home view
   */
  constructor(top: Place, bottom: Place, speed: number, private readonly direction: 'in' | 'out', span: number) {
    this.flight = new Flight(top, bottom, span);
    const { octaves } = this.flight;
    // Changing speed covers half the distance. A very short way never gets up to speed.
    const slow = (START.ramp + END.ramp) / 2;
    this.speed = Math.min(speed, octaves / slow);
    this.steady = this.speed > 0 ? octaves / this.speed - slow : 0;
    this.duration = START.rest + START.ramp + this.steady + END.ramp + END.rest;
  }

  at(time: number): Place {
    const t = (this.direction === 'in' ? time : this.duration - time) - START.rest;
    const { speed, steady } = this;
    let way: number;
    if (t <= 0) way = 0;
    else if (t < START.ramp) way = ramp(t / START.ramp) * START.ramp;
    else if (t < START.ramp + steady) way = START.ramp / 2 + t - START.ramp;
    else {
      const left = Math.max(0, 1 - (t - START.ramp - steady) / END.ramp);
      way = START.ramp / 2 + steady + END.ramp * (0.5 - ramp(left));
    }
    const { octaves } = this.flight;
    return this.flight.along(octaves > 0 ? Math.min(1, (way * speed) / octaves) : 1);
  }
}
