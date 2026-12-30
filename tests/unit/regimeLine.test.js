import { describe, it, expect } from 'vitest';
import { regimeLine } from '../../src/lib/regimeLine.js';

const LIVE = {
  agree: false,
  stale: false,
  asOf: '2026-12-30',
  bitcoin: { side: 'BELOW', distancePct: -3.69 },
  breadth: { upPctAverage: 52.9, averagedDays: 5, upPctLatest: 44.4 },
};

describe('regimeLine', () => {
  it('shows both readings, the latest day and whether they agree', () => {
    expect(regimeLine(LIVE)).toBe('BTC 3.7% below its 50-day line · 52.9% of coins in an uptrend (5-day average, latest 44.4%) · they disagree');
  });
  it('names a missing reading and claims no agreement', () => {
    expect(regimeLine({ ...LIVE, bitcoin: null, agree: null })).toBe('BTC trend line unavailable · 52.9% of coins in an uptrend (5-day average, latest 44.4%)');
    expect(regimeLine({ ...LIVE, breadth: null, agree: null })).toBe('BTC 3.7% below its 50-day line · share of coins in an uptrend unavailable');
  });
  it('says when Bitcoin closed on the line, and when the reading is stale', () => {
    expect(regimeLine({ ...LIVE, bitcoin: { side: 'ON', distancePct: 0 }, agree: null })).toMatch(/^BTC on its 50-day line · /);
    expect(regimeLine({ ...LIVE, stale: true, asOf: '2026-12-26' })).toMatch(/ · STALE, from 2026-12-26$/);
  });
});
