/**
 * The depth gauge: a scale of powers of ten that slides past a fixed pointer, like
 * the altimeter tape in a cockpit. Deeper is further down.
 */

import { arrivalLog2, type Leg } from '../explore/planner';

const PX_PER_DECADE = 26;
const LOG = Math.log2(10);

export interface Mark {
  /** Magnification in octaves. */
  zoom: number;
  kind: 'visited' | 'ahead' | 'bookmark';
}

export class Tape {
  readonly element = document.createElement('canvas');
  private readonly ctx = this.element.getContext('2d')!;
  private last = '';

  constructor() {
    this.element.className = 'tape';
    this.element.setAttribute('aria-hidden', 'true');
  }

  /** Minibrots on the course ahead, as marks. */
  static course(path: readonly Leg[], zoomForRadius: (radiusLog2: number) => number): Mark[] {
    return path.map((leg) => ({ zoom: zoomForRadius(arrivalLog2(leg.nucleus)), kind: 'ahead' }));
  }

  draw(zoom: number, marks: readonly Mark[], accent: string): void {
    const { element, ctx } = this;
    const w = element.clientWidth;
    const h = element.clientHeight;
    if (w === 0 || h === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const depth = zoom / LOG;
    const state = `${w}x${h}@${dpr} ${depth.toFixed(3)} ${accent} ${marks.map((m) => m.kind[0] + m.zoom.toFixed(1)).join()}`;
    if (state === this.last) return;
    this.last = state;
    if (element.width !== Math.round(w * dpr) || element.height !== Math.round(h * dpr)) {
      element.width = Math.round(w * dpr);
      element.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const mid = h / 2;
    const y = (decade: number): number => mid + (decade - depth) * PX_PER_DECADE;
    const reach = mid / PX_PER_DECADE + 1;
    const ink = 'rgb(242 239 230)';

    ctx.lineWidth = 1;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let d = Math.max(0, Math.ceil(depth - reach)); d <= depth + reach; d++) {
      const major = d % 10 === 0;
      const minor = d % 5 === 0;
      // Fade towards both ends.
      const fade = Math.max(0, 1 - (Math.abs(d - depth) / reach) ** 2);
      ctx.globalAlpha = fade * (major ? 0.9 : minor ? 0.6 : 0.34);
      const at = Math.round(y(d)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(w, at);
      ctx.lineTo(w - (major ? 20 : minor ? 14 : 8), at);
      ctx.stroke();
      if (minor && Math.abs(d - depth) > 0.6) {
        ctx.globalAlpha = fade * (major ? 0.85 : 0.55);
        const power = String(d);
        ctx.font = '11px "STIX Two Text", serif';
        const sup = ctx.measureText(power).width;
        ctx.fillText(power, w - 26, at - 4);
        ctx.font = '14px "STIX Two Text", serif';
        ctx.fillText('10', w - 27 - sup, at + 1);
      }
    }

    for (const m of marks) {
      const at = y(m.zoom / LOG);
      if (at < 6 || at > h - 6) continue;
      ctx.globalAlpha = Math.max(0.15, 1 - (Math.abs(at - mid) / mid) ** 2);
      ctx.beginPath();
      if (m.kind === 'bookmark') {
        ctx.fillStyle = accent;
        ctx.moveTo(w - 7, at - 5);
        ctx.lineTo(w - 1, at - 5);
        ctx.lineTo(w - 1, at + 5);
        ctx.lineTo(w - 4, at + 2);
        ctx.lineTo(w - 7, at + 5);
        ctx.fill();
        continue;
      }
      ctx.arc(w - 6, at, 4, 0, 2 * Math.PI);
      if (m.kind === 'visited') {
        ctx.fillStyle = ink;
        ctx.fill();
      } else {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // The pointer.
    ctx.globalAlpha = 1;
    ctx.fillStyle = accent;
    ctx.fillRect(w - 34, Math.round(mid) - 0.5, 34, 1.5);
    ctx.beginPath();
    ctx.moveTo(w - 42, mid - 5);
    ctx.lineTo(w - 34, mid + 0.25);
    ctx.lineTo(w - 42, mid + 5.5);
    ctx.fill();
  }
}
