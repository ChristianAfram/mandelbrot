import { Engine } from './engine';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const engine = new Engine(canvas);
engine.events.failure = (m) => console.error('ENGINE FAILURE', m);
window.addEventListener('resize', () => engine.resize());
engine.start();
(window as unknown as { __engine: Engine }).__engine = engine;
