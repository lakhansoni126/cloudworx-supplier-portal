import type { ClientSession } from 'mongodb';
import { startSession } from './db';
import { log } from './log';

export interface Tx {
  session: ClientSession;
  /** Runs after the transaction commits (socket emits). Discarded if the callback is retried or aborts. */
  after(fn: () => void | Promise<void>): void;
}

export async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  const session = startSession();
  try {
    let result: T | undefined;
    let hooks: (() => void | Promise<void>)[] = [];
    await session.withTransaction(
      async () => {
        hooks = [];
        result = await fn({ session, after: (h) => hooks.push(h) });
      },
      { readConcern: { level: 'majority' }, writeConcern: { w: 'majority' }, readPreference: 'primary' },
    );
    for (const h of hooks) {
      try {
        await h();
      } catch (e) {
        log.warn('after-commit hook failed', e);
      }
    }
    return result as T;
  } finally {
    await session.endSession();
  }
}
