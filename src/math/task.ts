/**
 * Cooperative long-running computations.
 *
 * A Task is a generator that yields whenever its time slice is used up. The
 * worker interleaves tasks and stays responsive to messages; tests and scripts
 * simply run them to completion.
 */
export type Task<T> = Generator<void, T, void>;

export const slice = {
  deadline: Infinity,
  expired(): boolean {
    return performance.now() > this.deadline;
  },
};

/** Run a task to the end without interruption. */
export function complete<T>(task: Task<T>): T {
  for (;;) {
    const r = task.next();
    if (r.done) return r.value;
  }
}
