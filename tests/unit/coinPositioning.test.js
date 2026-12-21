import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

const BODY = {
  status: 'partial',
  symbol: 'BTC',
  summary: 'BTC longs are about normal for the past 30 days on Binance. Binance: 70.8% of accounts long (usually 66.7-76.5%).',
  asOf: '2026-12-17T09:59:00.000Z',
  readings: [
    { id: 'binance_all_accounts', venue: 'Binance', label: 'Binance, all accounts', longPct: 70.8, shortPct: 29.2, asOf: '2026-12-17T09:59:00.000Z', longPct24hAgo: 68.0, contract: 'BTCUSDT', usual: { low: 66.7, high: 76.5, days: 30 }, vsUsual: 'normal' },
    { id: 'okx_all_accounts', venue: 'OKX', label: 'OKX, all accounts', longPct: 55.1, shortPct: 44.9, asOf: '2026-12-17T09:55:00.000Z', longPct24hAgo: null, contract: 'BTC contracts' },
  ],
  lines: [
    'BTC long share: 70.8% (Binance, all accounts, 09:59 UTC; 24h ago 68.0%)',
    'BTC long share: 55.1% (OKX, all accounts, 09:55 UTC)',
  ],
  unavailable: [{ label: 'Bybit, all accounts', reason: 'HTTP 403 (keyless venue: geo/WAF block, not a credential)' }],
  notListed: [],
  howToUse: 'Quote these lines as written, each with its label: the label says what is counted. Never average across venues or labels.',
};

const calls = [];
let reply = BODY;
vi.mock('../../src/lib/api-client.js', async (orig) => ({
  ...(await orig()),
  apiGet: vi.fn(async (route, query) => {
    calls.push({ route, query });
    return { schemaVersion: 1, data: reply, meta: { route } };
  }),
}));

const { registerCoinCommand } = await import('../../src/commands/coin.js');
const { renderPositioning } = await import('../../src/commands/coinRisk.js');
const { buildManifest } = await import('../../src/lib/manifest.js');

const run = async (...argv) => {
  const program = new Command().exitOverride().option('--json').option('--agent');
  registerCoinCommand(program);
  await program.parseAsync(['node', 'shumi', ...argv]);
};

describe('shumi coin positioning', () => {
  let spy;
  let out;
  beforeEach(() => {
    calls.length = 0;
    reply = BODY;
    out = '';
    spy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += s; return true; });
  });
  afterEach(() => spy.mockRestore());

  it('calls the positioning route for the symbol', async () => {
    await run('coin', 'positioning', 'BTC', '--json');
    expect(calls).toEqual([{ route: 'coin/positioning/BTC', query: {} }]);
  });

  it('--json carries every field of the envelope', async () => {
    await run('coin', 'positioning', 'BTC', '--json');
    const env = JSON.parse(out);
    expect(env.schemaVersion).toBe(1);
    expect(env.data).toEqual(BODY);
  });

  it('the human view leads with the summary, then one row per reading', () => {
    renderPositioning(BODY);
    expect(out).toBe(
      'BTC longs are about normal for the past 30 days on Binance. Binance: 70.8% of accounts long (usually 66.7-76.5%).\n' +
      '\n' +
      '                       Long now  24h ago  Usual, 30 days\n' +
      'Binance, all accounts     70.8%    68.0%      66.7-76.5%\n' +
      'OKX, all accounts         55.1%        -               -\n' +
      'unavailable: Bybit, all accounts\n',
    );
    expect(out).not.toContain('HTTP 403');
  });

  it('--coin-id pins the coin', async () => {
    await run('coin', 'positioning', 'TON', '--coin-id', 'the-open-network', '--json');
    expect(calls).toEqual([{ route: 'coin/positioning/TON', query: { coinId: 'the-open-network' } }]);
  });

  it('the human view says when no venue lists the coin', () => {
    renderPositioning({ status: 'not_listed', symbol: 'FOO', readings: [], lines: [], unavailable: [], notListed: ['Binance, all accounts', 'OKX, all accounts'] });
    expect(out).toBe('FOO: no futures contract on Binance, Bybit or OKX.\n');
  });

  it('perps that belong to another coin are not called missing', () => {
    const note = "Binance's FOO perp trades at $5 and this coin at $0.01, so that perp is another asset and gives no long share.";
    renderPositioning({ status: 'not_listed', symbol: 'FOO', readings: [], lines: [], unavailable: [], notListed: [], otherAsset: [{ venue: 'Binance', note }] });
    expect(out).toBe(`FOO: no long share for this coin.\n${note}\n`);
  });

  it('a new perp names how many days its range covers', () => {
    renderPositioning({ ...BODY, readings: BODY.readings.map((r) => (r.usual ? { ...r, usual: { ...r.usual, days: 17 } } : r)) });
    expect(out).toContain('Usual, 17 days');
  });

  it('the human view lists labels a venue does not list next to the readings', () => {
    renderPositioning({ ...BODY, status: 'ok', unavailable: [], notListed: ['Bybit, all accounts'] });
    expect(out).toContain('not listed: Bybit, all accounts\n');
  });

  it('the output schema in `shumi commands --json` documents every field', () => {
    const program = new Command().name('shumi').version('0.0.0');
    registerCoinCommand(program);
    const coin = buildManifest(program).commands.find((c) => c.name === 'coin');
    const fields = coin.subcommands.find((c) => c.name === 'positioning').output.fields;
    expect(Object.keys(fields).sort()).toEqual(['asOf', 'howToUse', 'lines', 'notListed', 'otherAsset', 'readings', 'status', 'summary', 'symbol', 'unavailable']);
  });
});
