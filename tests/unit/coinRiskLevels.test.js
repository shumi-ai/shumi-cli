import { describe, it, expect } from 'vitest';
import { levelsSummary } from '../../src/commands/coinRisk.js';

describe('levelsSummary', () => {
  it('is null when the payload has no levels', () => {
    expect(levelsSummary(undefined)).toBeNull();
  });
  it('says so when the block is unavailable', () => {
    expect(levelsSummary({ status: 'unavailable', reason: 'stale', plan_long: { status: 'unavailable', reason: 'stale' } })).toBe('unavailable (stale)');
  });
  it('summarises support, resistance and the long plan on one line', () => {
    const line = levelsSummary({
      next_support: { price: 95 },
      next_resistance: { price: 110 },
      plan_long: { entry: { low: 95, high: 96 }, stop: { price: 90 }, take_profit: { price: 110 }, rr: 3, conviction: { score: 7 } },
      plan_short: { status: 'unavailable', reason: 'no_breakdown_short_rwa' },
    });
    expect(line).toContain('support 95 | resistance 110 | long entry 95-96 stop 90 tp 110 R:R 3 7/10');
    expect(line).not.toContain('short');
    expect(line).not.toContain('\n');
  });
  it('marks thin-market levels as indicative and a projected take-profit as a projection', () => {
    const line = levelsSummary({
      status: 'ok',
      next_support: { price: 1.2 },
      next_resistance: { status: 'unavailable', reason: 'no_level_above' },
      plan_long: { entry: { low: 1.2, high: 1.25 }, stop: { price: 1.1 }, take_profit: { price: 1.5, projected: true }, rr: 2 },
      thin_market: { value: true, note: 'levels indicative', reason: 'outside_market_health_universe' },
    });
    expect(line).toContain('tp 1.5 (2R projection)');
    expect(line).toContain('indicative only: outside_market_health_universe');
    expect(line).not.toContain('resistance');
  });
});
