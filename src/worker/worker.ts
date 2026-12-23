/// <reference lib="webworker" />
import { serve } from './serve';
import type { ToWorker } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const handle = serve((message, transfer) => scope.postMessage(message, transfer));
scope.onmessage = (e: MessageEvent<ToWorker>) => handle(e.data);
