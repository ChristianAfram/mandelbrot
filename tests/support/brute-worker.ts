/** Iterates points in arbitrary precision, one after the other, in a thread of its own. */

import { parentPort } from 'node:worker_threads';
import { escapeExact, type ExactResult } from '../../src/math/escape';
import { complete } from '../../src/math/task';
import type { CPoint } from '../../src/math/bigfixed';

export interface BruteRequest {
  id: number;
  point: CPoint;
  prec: number;
  maxIter: number;
}

export interface BruteReply {
  id: number;
  result: ExactResult;
}

parentPort!.on('message', ({ id, point, prec, maxIter }: BruteRequest) => {
  const reply: BruteReply = { id, result: complete(escapeExact(point, prec, maxIter)) };
  parentPort!.postMessage(reply);
});
