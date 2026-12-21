import type { z } from 'zod';
import { ApiError } from './errors';

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Request validation failed', { issues: r.error.issues });
  return r.data;
}
