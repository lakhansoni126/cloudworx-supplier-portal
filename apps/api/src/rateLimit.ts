import { clock } from './clock';

/** Fixed-window counter per key. In-memory: one API process. Returns true while the key is within `max` hits per window. */
export function windowLimiter(windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string, max: number): boolean => {
    const now = clock.realMs();
    const h = hits.get(key);
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    if (!h || h.reset < now) {
      hits.set(key, { n: 1, reset: now + windowMs });
      return true;
    }
    return ++h.n <= max;
  };
}
