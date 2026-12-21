import { ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { clock } from '../src/clock';
import { assertSafeConfig } from '../src/config';
import { buildReview, computeTotals } from '../src/domain/review';
import type { Correction, ExtractionResult, Field, Flag, QuoteVersionDoc } from '../src/types';

const f = (field: string, value: number | string | null, confidence = 1): Field => ({ field, value, confidence, reason: null, cell: null, raw: null });
const fieldsOf = (partNumber: string | null, total: number) => [f('partNumber', partNumber), f('tooling', 1), f('totalUnitPrice', total)];
const flag = (over: Partial<Flag>): Flag => ({ code: 'X', severity: 'error', field: null, partNumber: null, cell: null, message: 'm', ...over });
const version = (result: Partial<ExtractionResult>, corrections: Correction[] = []): QuoteVersionDoc =>
  ({ result: { status: 'ok', currency: f('currency', 'EUR'), columnMap: [], lines: [], flags: [], needsReview: false, ...result }, corrections }) as QuoteVersionDoc;

describe('buildReview', () => {
  it('blocks a quote that lacks the RFQ part (PART_NOT_FOUND matches no line) and never shows another part\'s price', () => {
    const v = version({
      lines: [{ partNumber: 'BRK-9999', row: 7, fields: fieldsOf('BRK-9999', 1.11) }],
      flags: [flag({ code: 'PART_NOT_FOUND', field: 'partNumber', partNumber: 'BRK-1001' })],
    });
    expect(buildReview(v).pending).toEqual([{ partNumber: 'BRK-1001', field: null }]);
    expect(computeTotals(v, 'BRK-1001')).toEqual({ totalUnitPrice: null, currency: 'EUR' });
    expect(computeTotals(v)?.totalUnitPrice).toBe(1.11); // no RFQ part known: first line
  });

  it('keys part-less lines by row so each can be corrected; a part-less flag no longer hits every line', () => {
    const lines = [{ partNumber: null, row: 7, fields: fieldsOf(null, 5) }, { partNumber: null, row: 8, fields: fieldsOf(null, 6) }];
    const flags = [flag({ code: 'MISSING_VALUE', field: 'tooling', cell: 'F7' })];
    const rv = buildReview(version({ lines, flags }));
    expect(rv.lines.map((l) => l.partNumber)).toEqual(['#7', '#8']);
    expect(rv.pending).toEqual([{ partNumber: '#7', field: 'tooling' }]);
    const fix: Correction = { partNumber: '#7', field: 'tooling', originalValue: 1, value: 2, action: 'correct', by: new ObjectId(), at: new Date(0) };
    expect(buildReview(version({ lines, flags }, [fix])).pending).toEqual([]);
  });

  it('an error flag without a line (COLUMN_NOT_FOUND) is unresolvable, not a wildcard over every line', () => {
    const v = version({ lines: [{ partNumber: 'BRK-1001', row: 7, fields: fieldsOf('BRK-1001', 5) }], flags: [flag({ code: 'COLUMN_NOT_FOUND', field: 'tooling' })] });
    const rv = buildReview(v);
    expect(rv.lines[0].fields.every((x) => !x.needsReview)).toBe(true);
    expect(rv.pending).toEqual([{ partNumber: null, field: null }]);
  });
});

describe('clock', () => {
  it('now() honours the offset, realMs() does not', () => {
    clock.apply(3_600_000);
    try {
      const skew = clock.now().getTime() - clock.realMs();
      expect(skew).toBeGreaterThanOrEqual(3_600_000 - 50);
      expect(skew).toBeLessThan(3_600_000 + 1000);
      expect(Math.abs(clock.realMs() - Date.now())).toBeLessThan(1000);
    } finally {
      clock.apply(0);
    }
  });
});

describe('assertSafeConfig', () => {
  const ok = { jwtSecret: 'x'.repeat(32), enableDevClock: false, seedOnStart: false };
  it('refuses development defaults in production', () => {
    expect(() => assertSafeConfig(ok, 'production')).not.toThrow();
    expect(() => assertSafeConfig({ ...ok, jwtSecret: 'dev-only-change-me' }, 'production')).toThrow(/JWT_SECRET/);
    expect(() => assertSafeConfig({ ...ok, jwtSecret: 'short' }, 'production')).toThrow(/JWT_SECRET/);
    expect(() => assertSafeConfig({ ...ok, enableDevClock: true }, 'production')).toThrow(/ENABLE_DEV_CLOCK/);
    expect(() => assertSafeConfig({ ...ok, seedOnStart: true }, 'production')).toThrow(/SEED_ON_START/);
    expect(() => assertSafeConfig({ jwtSecret: 'dev-only-change-me', enableDevClock: true, seedOnStart: true }, 'development')).not.toThrow();
  });
});
