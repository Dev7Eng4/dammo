import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * One Flow job at a time in this server process.
 *
 * Every Flow job picks its profile from the same ordered list, so two jobs started together land on
 * the same Chrome profile and page. Flow saves "the first new tile in the grid", so one job then
 * saved the other job's image (two videos' character sheets came out as the same man), and each job
 * closes its profiles when it ends, killing the other job's page mid-generation.
 *
 * Jobs queue instead. A call made inside a job that already holds the lock (the image batch calling
 * the per-image runner, the failover helpers) runs straight away, so nesting cannot deadlock.
 */
const holder = new AsyncLocalStorage<true>();
let tail: Promise<void> = Promise.resolve();
let waiting = 0;

export function isFlowJobLockHeld(): boolean {
  return holder.getStore() === true;
}

export async function withFlowJobLock<T>(label: string, job: () => Promise<T>): Promise<T> {
  if (isFlowJobLockHeld()) return job();

  const previous = tail;
  let release!: () => void;
  tail = new Promise<void>(resolve => {
    release = resolve;
  });

  waiting += 1;
  if (waiting > 1) console.log(`[flow-lock] ${label}: waiting for ${waiting - 1} Flow job(s) ahead`);
  try {
    await previous;
  } finally {
    waiting -= 1;
  }

  try {
    return await holder.run(true, job);
  } finally {
    release();
  }
}
