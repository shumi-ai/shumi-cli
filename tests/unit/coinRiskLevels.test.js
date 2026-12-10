import { describe, it, expect } from 'vitest';
import { levelsSummary } from '../../src/commands/coinRisk.js';

describe('levelsSummary', () => {
  it('is null when the payload has no levels', () => {
    expect(levelsSummary(undefined)).toBeNull();
  });
  it('says so when the block is unavailable', () => {
    expect(levelsSummary({ unavailable: true, reason: 'stale' })).toBe('unavailable (stale)');
  });
  it('summarises support, resistance and the long plan on one line', () => {
    const line = levelsSummary({
      next_support: { price: 95 },
      next_resistance: { price: 110 },
      plan_long: { entry: { low: 95, high: 96 }, stop: { price: 90 }, take_profit: { price: 110 }, rr: 3, conviction: { score: 7 } },
      plan_short: { unavailable: true },
    });
    expect(line).toContain('support 95 | resistance 110 | long entry 95-96 stop 90 tp 110 R:R 3 7/10');
    expect(line).not.toContain('short');
    expect(line).not.toContain('\n');
  });
});
