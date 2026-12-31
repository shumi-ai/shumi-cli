import { describe, it, expect, vi } from 'vitest';
import { __test } from '../../src/commands/brief.js';

const { pnlPct, fmtPrice, dirGlyph, clampInt, byExitDateDesc, positionLine, exitLine, watchLine, splitWatch, renderHuman } = __test;

// strip ANSI so assertions read the plain text the user sees
const plain = (s) => s.replace(/\[[0-9;]*m/g, '');

describe('pnlPct — P&L computed from entry/current/direction', () => {
  it('long: gain when price rises', () => {
    expect(pnlPct(100, 110, 'long')).toBeCloseTo(10);
  });
  it('short: gain when price falls', () => {
    expect(pnlPct(100, 90, 'short')).toBeCloseTo(10);
  });
  it('long: loss when price falls', () => {
    expect(pnlPct(100, 90, 'long')).toBeCloseTo(-10);
  });
  it('returns null on missing/zero/NaN inputs', () => {
    expect(pnlPct(100, null, 'long')).toBeNull();
    expect(pnlPct(0, 50, 'long')).toBeNull();
    expect(pnlPct('x', 50, 'long')).toBeNull();
  });
});

describe('fmtPrice — tiered price formatting', () => {
  it.each([
    [98500, '$98,500'],
    [12.34, '$12.34'],
    [0.0001234, '$0.0001234'],
  ])('formats %s → %s', (n, expected) => {
    expect(fmtPrice(n)).toBe(expected);
  });
  it('handles missing price', () => {
    expect(fmtPrice(null)).toBe('—');
    expect(fmtPrice(undefined)).toBe('—');
  });
});

describe('dirGlyph', () => {
  it('maps direction to colored glyph', () => {
    expect(plain(dirGlyph('long'))).toBe('▲');
    expect(plain(dirGlyph('short'))).toBe('▼');
    expect(plain(dirGlyph('weird'))).toBe('•');
  });
});

describe('clampInt — flag parsing bounds', () => {
  it('parses valid ints, falls back, and caps at 50', () => {
    expect(clampInt('7', 5)).toBe(7);
    expect(clampInt('notanumber', 5)).toBe(5);
    expect(clampInt('0', 5)).toBe(5);
    expect(clampInt('999', 5)).toBe(50);
  });
});

describe('byExitDateDesc — most recent exits first', () => {
  it('sorts descending by exitDate', () => {
    const rows = [{ exitDate: '2026-01-10' }, { exitDate: '2026-01-20' }, { exitDate: '2026-01-15' }];
    const sorted = rows.slice().sort(byExitDateDesc);
    expect(sorted.map((r) => r.exitDate)).toEqual(['2026-01-20', '2026-01-15', '2026-01-10']);
  });
});

// Fixtures mirror the verified coinrotator-ai response shapes.
describe('positionLine — open position (regime/active + walkforward/positions shape)', () => {
  it('renders symbol, entry→current, computed P&L%, hold days', () => {
    const p = { symbol: 'btc', direction: 'long', entryPrice: 98500, currentPrice: 99200, holdDays: 3 };
    const line = plain(positionLine(p));
    expect(line).toContain('▲');
    expect(line).toContain('BTC');
    expect(line).toContain('$98,500');
    expect(line).toContain('$99,200');
    expect(line).toContain('+0.7%');
    expect(line).toContain('3d');
  });
  it('degrades gracefully when currentPrice is null', () => {
    const p = { symbol: 'eth', direction: 'long', entryPrice: 3450, currentPrice: null, holdDays: 1 };
    const line = plain(positionLine(p));
    expect(line).toContain('ETH');
    expect(line).toContain('no live price');
  });
});

describe('exitLine — closed trade (walkforward/outcomes shape)', () => {
  it('renders returnPct (already a percent), hold days, exit reason', () => {
    const e = { symbol: 'sol', direction: 'long', returnPct: -0.9, holdDays: 2, exitReason: 'band_touch_exit', exitDate: '2026-01-20' };
    const line = plain(exitLine(e));
    expect(line).toContain('SOL');
    expect(line).toContain('-0.9%');
    expect(line).toContain('2d');
    expect(line).toContain('band_touch_exit');
  });
});

describe('watchLine — pending signal (futures/state shape)', () => {
  it('renders asset, signalType, regime, conviction', () => {
    const w = { asset: 'bnb', direction: 'long', signalType: 'st_flip', regime: 'OVEREXTENDED', conviction: 'high', resolvedAt: null };
    const line = plain(watchLine(w));
    expect(line).toContain('BNB');
    expect(line).toContain('st_flip');
    expect(line).toContain('OVEREXTENDED');
    expect(line).toContain('high');
  });
});

describe('splitWatch — only signals seen in the last 7 days are something to watch', () => {
  const NOW = Date.parse('2026-12-30T08:00:00Z');
  const sig = (asset, lastSeenAt, resolvedAt = null) => ({ asset, lastSeenAt, resolvedAt });

  it('leaves out old and resolved signals, and dates the newest open one', () => {
    const { fresh, newest } = splitWatch([
      sig('BTC', '2026-12-29T10:00:00Z'), sig('PAXG', '2026-10-10T16:05:01Z'), sig('SOL', '2026-12-30T07:00:00Z', '2026-12-30T07:30:00Z'), sig('BNB', null),
    ], NOW);
    expect(fresh.map((s) => s.asset)).toEqual(['BTC']);
    expect(newest).toBe('2026-12-29');
  });
  it('still dates the newest one when all are old', () => {
    expect(splitWatch([sig('PAXG', '2026-10-10T16:05:01Z'), sig('BTC', '2026-10-09T00:00:00Z')], NOW)).toEqual({ fresh: [], newest: '2026-10-10' });
  });
  it('survives a failed or empty upstream', () => {
    expect(splitWatch(null, NOW)).toEqual({ fresh: [], newest: null });
    expect(splitWatch([], NOW)).toEqual({ fresh: [], newest: null });
  });
});

describe('exitLine — says when the trade closed', () => {
  it('shows the exit date', () => {
    expect(plain(exitLine({ symbol: 'LINK', direction: 'long', returnPct: 1.77, holdDays: 69, exitReason: 'btc_gate_closed', exitDate: '2026-05-28T00:00:00.000Z' })))
      .toBe('▲ LINK    +1.8% 69d btc_gate_closed · closed 2026-05-28');
  });
});

describe('renderHuman — a failed source never reads as "none"', () => {
  const render = (d) => {
    const spy = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      renderHuman({ regime: null, walkforwardPositions: [], outcomes: [], outcomesSummary: null, watch: [], ...d }, { exits: 5, watch: 5 });
      return plain(spy.mock.calls.map(([s]) => s).join(''));
    } finally { spy.mockRestore(); }
  };

  it('marks each failed section and leaves it out of the counts', () => {
    const text = render({ walkforwardPositions: null, watch: null });
    expect(text).toContain('REGIME   could not load');
    expect(text).toContain('POSITIONS  could not load');
    expect(text).toContain('RECENT EXITS  (none)');
    expect(text).toContain('WATCH  could not load');
    expect(text).not.toMatch(/\d open|\d watching/);
  });
  it('keeps "none" and the counts for sources that loaded empty', () => {
    const text = render({});
    expect(text).toContain('SUMMARY  0 open · 0 watching');
    expect(text).toContain('POSITIONS  (none)');
    expect(text).toContain('WATCH  (none)');
  });
});
