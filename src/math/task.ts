/**
 * Cooperative long-running computations.
 *
 * A Task is a generator that yields whenever its time slice is used up. The
 * worker interleaves tasks and stays responsive to messages; tests and scripts
 * simply run them to completion. A task that yields a promise has to wait for it.
 */
export type Task<T> = Generator<void | Promise<void>, T, void>;

export const slice = {
  deadline: Infinity,
  expired(): boolean {
    return performance.now() > this.deadline;
  },
};

/** Let others work until a promise is settled. */
export function* wait<T>(promise: Promise<T>): Task<T> {
  const got: { value?: T; error?: unknown; state: 'open' | 'done' | 'failed' } = { state: 'open' };
  const settled = promise.then(
    (value) => { Object.assign(got, { value, state: 'done' }); },
    (error: unknown) => { Object.assign(got, { error, state: 'failed' }); },
  );
  while (got.state === 'open') yield settled;
  if (got.state === 'failed') throw got.error;
  return got.value as T;
}

/** Run a task to the end without interruption. */
export function complete<T>(task: Task<T>): T {
  for (;;) {
    const r = task.next();
    if (r.done) return r.value;
  }
}

/** The same for tasks that may have to wait. */
export async function finish<T>(task: Task<T>): Promise<T> {
  for (;;) {
    const r = task.next();
    if (r.done) return r.value;
    await r.value;
  }
}
