import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

const apiGet = vi.fn();
vi.mock('../../src/lib/api-client.js', async (orig) => ({ ...(await orig()), apiGet }));

const { registerMarketCommand, renderFastMoves, tradeLine } = await import('../../src/commands/market.js');

async function run(...args) {
  const program = new Command().exitOverride();
  registerMarketCommand(program);
  await program.parseAsync(['node', 'shumi', 'market', 'fast-moves', ...args]);
}

describe('market fast-moves --plans', () => {
  beforeEach(() => {
    apiGet.mockReset().mockResolvedValue({ schemaVersion: 1, data: { status: 'ok' }, meta: {} });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks for trade plans only when the flag is set', async () => {
    await run();
    expect(apiGet).toHaveBeenLastCalledWith('market/fast-moves', {});
    await run('--plans');
    expect(apiGet).toHaveBeenLastCalledWith('market/fast-moves', { plans: '1' });
  });
});

describe('fast-moves human view', () => {
  afterEach(() => vi.restoreAllMocks());
  const id = (s) => s;
  const chalk = { bold: id, dim: id };
  const row = (symbol, move4hPct, extra = {}) => ({ symbol, move4hPct, move24hPct: 1, dailyTrend: 'UP', dailyTrendSince: '2026-12-01', ...extra });
  const render = (d) => {
    const out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out.push(String(s)); return true; });
    renderFastMoves(d, chalk);
    return out.join('');
  };

  it('shows rising and falling coins, with the plan or the reason there is none', () => {
    const plan = { status: 'ok', entry: { low: 1.1, high: 1.2 }, stop: { price: 1 }, take_profit: { price: 1.6 }, rr: 3, conviction: { score: 7 } };
    const out = render({
      status: 'ok', sectors: [],
      movers: { up: [row('TRAC', 10, { trade: { side: 'long', plan, asOf: '2026-12-14T00:00:00.000Z' } }), row('BR', 11)], down: [row('DCR', -5, { trade: { none: 'weak_setup' } })] },
    });
    expect(out).toContain('TRAC');
    expect(out).toContain('long entry 1.1-1.2 stop 1 tp 1.6 R:R 3 7/10  (levels as of 2026-12-14)');
    expect(out).toContain('BR');
    expect(out).toContain('DCR');
    expect(out).toContain('no trade plan: the setup scores too low');
  });

  it('says nothing about plans when none were asked for', () => {
    expect(tradeLine(undefined)).toBeNull();
    expect(render({ status: 'ok', sectors: [], movers: { up: [row('TRAC', 10)], down: [] } })).not.toContain('trade plan');
  });

  it('passes an unknown reason through, and reports a missing reading', () => {
    expect(tradeLine({ none: 'no_data' })).toBe('no trade plan: no_data');
    expect(render({ status: 'no_data', reason: 'live prices unavailable' })).toBe('no reading: live prices unavailable\n');
  });
});
