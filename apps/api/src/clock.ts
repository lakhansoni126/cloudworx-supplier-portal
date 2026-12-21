import type { ClientSession } from 'mongodb';
import { cols } from './db';

// The only place allowed to read the real time (see scripts/check-clock.mjs).
let offsetMs = 0;

export const clock = {
  now: () => new Date(Date.now() + offsetMs),
  /** Wall-clock ms, unaffected by the dev offset: JWT expiry uses real time. */
  realMs: () => Date.now(),
  offsetMs: () => offsetMs,
  async load() {
    const s = await cols.settings.findOne({ _id: 'clock' });
    offsetMs = s?.offsetMs ?? 0;
  },
  /** Persist inside the caller's transaction; call apply() with the result after commit. */
  async advance(ms: number, session: ClientSession): Promise<number> {
    const s = await cols.settings.findOneAndUpdate({ _id: 'clock' }, { $inc: { offsetMs: ms }, $set: { updatedAt: new Date(Date.now() + offsetMs + ms) } }, { upsert: true, returnDocument: 'after', session });
    return s?.offsetMs ?? 0;
  },
  async reset(session: ClientSession): Promise<number> {
    await cols.settings.updateOne({ _id: 'clock' }, { $set: { offsetMs: 0, updatedAt: new Date(Date.now()) } }, { upsert: true, session });
    return 0;
  },
  apply: (ms: number) => {
    offsetMs = ms;
  },
};
