import { Engine } from './engine';
import { Autopilot } from './explore/autopilot';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const engine = new Engine(canvas);
const autopilot = new Autopilot(engine);
engine.events.failure = (m) => console.error('ENGINE FAILURE', m);
engine.events.frame = (dt, now) => autopilot.update(dt, now);
window.addEventListener('resize', () => engine.resize());
engine.start();
Object.assign(window, { __engine: engine, __autopilot: autopilot });
