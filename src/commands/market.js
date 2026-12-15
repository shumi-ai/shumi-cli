import { apiGet } from '../lib/api-client.js';
import { renderOk, renderErr, spinner } from '../lib/output.js';
import { typedAction, addUniversalFlags } from '../lib/typedCmd.js';
import { withSchema } from '../lib/schema.js';
import { formatPrice, formatRelative } from '../lib/smartFormat.js';
import { planLine } from './coinRisk.js';

export function registerMarketCommand(program) {
  const market = program
    .command('market')
    .description('market-wide data (health, global, crossing, prices, baselines, fast-moves, coinbase-premium, btc-kalman)')
    .action(typedAction({
      route: 'market/health',
      spinner: 'market health…',
    }));

  market
    .command('health')
    .description('market health (UP/HODL/DOWN distribution)')
    .option('--context', 'include full context bundle')
    .action(typedAction({
      route: 'market/health',
      query: (ctx, opts) => (opts.context ? { context: '1' } : {}),
      spinner: 'market health…',
    }));

  market
    .command('global')
    .description('global market aggregates (BTC dominance, total mcap, etc.)')
    .action(typedAction({ route: 'market/global', spinner: 'global market…' }));

  market
    .command('crossing')
    .description('market regime trend-crossing signals')
    .action(typedAction({ route: 'market/crossing', spinner: 'market crossing…' }));

  market
    .command('baselines')
    .description('time-based price baselines (4h/24h/7d)')
    .option('--symbols <list>', 'comma-separated symbols')
    .option('--horizons <list>', 'comma-separated horizons (4h,24h,7d)')
    .action(typedAction({
      route: 'market/baselines',
      query: (ctx, opts) => ({
        ...(opts.symbols && { symbols: opts.symbols }),
        ...(opts.horizons && { horizons: opts.horizons }),
      }),
      spinner: 'market baselines…',
    }));

  const fastMoves = market
    .command('fast-moves')
    .description('what is moving unusually fast right now: market flag, sectors, coin movers (4h/24h vs the market)')
    .option('--plans', 'add a trade plan, or the reason there is none, to the top 3 movers')
    .action(typedAction({
      route: 'market/fast-moves',
      query: (ctx, opts) => (opts.plans ? { plans: '1' } : {}),
      spinner: 'fast moves…',
      human: renderFastMoves,
    }));
  addUniversalFlags(fastMoves);
  withSchema(fastMoves, {
    kind: 'object',
    fields: {
      status: "string — 'ok' or 'no_data' (with reason)",
      asOf: 'string (ISO time)',
      window: 'string — how the 4h/24h moves are measured',
      market: 'object<{ median4hPct, median24hPct, btc4hPct, btc24hPct, coinsUp4h, coinsDown4h, coinsTracked, flag: selloff|rally|null, perps? }>',
      sectors: 'array<sector rows with leaders>',
      movers: 'object<{ up, down }> — coin rows with move vs the market; with --plans the top 3 also carry trade: { side, plan, context?, asOf?, thinMarket? } or { none: reason }',
      quiet: 'boolean — nothing unusual right now',
    },
  });

  const premium = market
    .command('coinbase-premium')
    .description('Coinbase spot vs offshore premium for BTC or ETH (US spot demand read)')
    .option('--asset <asset>', 'BTC or ETH (default: both, under assets)')
    .action(typedAction({
      route: 'market/coinbase-premium',
      query: (ctx, opts) => (opts.asset ? { asset: String(opts.asset).toUpperCase() } : {}),
      spinner: 'coinbase premium…',
    }));
  addUniversalFlags(premium);
  withSchema(premium, {
    kind: 'object',
    fields: {
      status: 'string — ok | partial | unavailable',
      assets: 'object — without --asset: { BTC, ETH }, each shaped like the single-asset reply below',
      asset: 'string — with --asset: BTC or ETH',
      premiumPct: 'number — current premium in percent (positive = US spot demand pays more)',
      sign: 'string — premium | discount | flat',
      series: 'array<{ t, premiumPct, partial }> | null — hourly premium path, last 24h',
      seriesNote: 'string — how the series was built, or why it is missing',
      min24h: '{ premiumPct, t } | null',
      max24h: '{ premiumPct, t } | null',
      reason: 'string — set when status is unavailable',
    },
  });

  const kalman = market
    .command('btc-kalman')
    .description('which side of its 50-day Kalman line Bitcoin last closed on, and the distance')
    .action(typedAction({ route: 'market/btc-kalman50', spinner: 'BTC Kalman 50…' }));
  addUniversalFlags(kalman);
  withSchema(kalman, {
    kind: 'object',
    fields: {
      available: 'boolean — false when the daily closes are missing or stale (then side is null and message says why)',
      side: 'string | null — above | below the 50-day Kalman line at the last daily close',
      distancePct: 'number — distance of the close from the line, in percent',
      close: 'number', kalman50: 'number',
      sinceDay: 'string — first day of the current side', daysOnSide: 'number',
      asOf: 'string — daily close the reading is based on',
    },
  });

  market
    .command('prices')
    .description('bulk live prices (optionally with 4h/24h/7d baselines)')
    .option('--symbols <list>', 'comma-separated symbols (e.g. BTC,ETH,SOL)')
    .option('--baselines', 'include 4h/24h/7d baseline overlay')
    .action(async function () {
      const opts = this.optsWithGlobals();
      const sp = spinner('fetching prices…', opts);
      try {
        const env = await apiGet('market/prices', {
          ...(opts.symbols && { symbols: opts.symbols }),
          ...(opts.baselines && { baselines: '1' }),
        });
        sp.stop();
        renderOk(env, opts, (d, chalk) => {
          const prices = d.prices || d;
          const baselines = d.baselines;
          const entries = Object.entries(prices).slice(0, 50);
          const head = baselines
            ? 'SYMBOL'.padEnd(12) + 'PRICE'.padEnd(14) + '4h'.padEnd(10) + '24h'.padEnd(10) + '7d'
            : 'SYMBOL'.padEnd(12) + 'PRICE'.padEnd(14) + 'SOURCE'.padEnd(12) + 'AS OF';
          process.stdout.write(chalk.bold(head) + '\n');
          for (const [k, v] of entries) {
            // Upstream rows are objects { price, source, ts }; tolerate a bare
            // scalar too. Previously `String(v)` printed "[object Object]".
            const isObj = v && typeof v === 'object';
            const raw = isObj ? v.price : v;
            // Number(null) / Number('') are 0 — guard so a missing price shows
            // "—", not a confident "$0.000".
            const priceNum = raw == null || raw === '' ? NaN : Number(raw);
            const priceStr = (Number.isFinite(priceNum) ? formatPrice(priceNum) : '—').padEnd(14);
            const label = k.toUpperCase().padEnd(12);
            if (baselines) {
              const b = baselines?.[k] || {};
              process.stdout.write(label + priceStr + `${fmt(b.b4h)} ${fmt(b.b24h)} ${fmt(b.b7d)}\n`);
            } else {
              const source = String(isObj && v.source ? v.source : '—').padEnd(12);
              const age = isObj && v.ts ? ageOf(v.ts) : '';
              process.stdout.write(label + priceStr + chalk.dim(source + age) + '\n');
            }
          }
          if (Object.keys(prices).length > 50) {
            process.stdout.write(chalk.dim(`\n(showing 50 of ${Object.keys(prices).length}; pass --json for all)\n`));
          }
        });
      } catch (err) { sp.stop(); renderErr(err, opts); }
    });
}

const NO_PLAN = {
  weak_setup: 'the setup scores too low',
  equal_conviction: 'long and short score the same',
  incomplete_plan: 'no complete plan (entry, stop or target missing)',
  timeout: 'price levels took too long, try again',
  error: 'price levels could not be read, try again',
};

const pct = (n) => (typeof n === 'number' && Number.isFinite(n) ? `${n > 0 ? '+' : ''}${n.toFixed(2)}%` : '—');

/** The trade line under a mover; null when the server sent no `trade` (no --plans, or not a top-3 mover). */
export function tradeLine(trade) {
  if (!trade) return null;
  const line = trade.side && trade.plan ? planLine(trade.side, trade.plan) : null;
  if (!line) return `no trade plan: ${NO_PLAN[trade.none] ?? trade.none ?? 'no data'}`;
  return line + (trade.asOf ? `  (levels as of ${String(trade.asOf).slice(0, 10)})` : '') + (trade.thinMarket ? '  (thin market, indicative only)' : '');
}

// The generic view shows one array per object, so it printed the falling coins and hid the rising
// ones, and it has no room for a trade plan.
export function renderFastMoves(d, chalk) {
  const out = (s = '') => process.stdout.write(`${s}\n`);
  if (d?.status && d.status !== 'ok') return out(`no reading: ${d.reason ?? d.status}`);
  const m = d?.market;
  if (m) {
    out(chalk.bold(m.flag ? `Market-wide ${m.flag}` : 'No market-wide move'));
    out(`  4h   median ${pct(m.median4hPct)}   BTC ${pct(m.btc4hPct)}   ${m.coinsUp4h} up, ${m.coinsDown4h} down of ${m.coinsTracked}`);
    out(`  24h  median ${pct(m.median24hPct)}   BTC ${pct(m.btc24hPct)}`);
    for (const side of ['strongest', 'weakest']) {
      const rows = m.perps?.[side];
      if (rows?.length) out(`  ${side} perps  ${rows.map((r) => `${r.symbol} ${pct(r.move4hPct)}`).join(', ')}`);
    }
  }
  if (d?.sectors?.length) {
    out(`\n${chalk.bold('Sectors (4h)')}`);
    for (const s of d.sectors) {
      const leaders = (s.leaders ?? []).map((c) => `${c.symbol} ${pct(c.move4hPct)}`).join(', ');
      out(`  ${String(s.sector).padEnd(24)} ${pct(s.move4hPct).padEnd(9)} vs market ${pct(s.vsMarket4hPct)}${leaders ? `   ${leaders}` : ''}`);
    }
  }
  for (const [side, title] of [['up', 'Moving up'], ['down', 'Moving down']]) {
    const rows = d?.movers?.[side];
    if (!rows?.length) continue;
    out(`\n${chalk.bold(title)}`);
    for (const c of rows) {
      const trend = c.dailyTrend ? `daily trend ${c.dailyTrend} since ${c.dailyTrendSince ?? '—'}` : 'daily trend —';
      out(`  ${String(c.symbol).padEnd(10)} 4h ${pct(c.move4hPct).padEnd(9)} 24h ${pct(c.move24hPct).padEnd(9)} ${trend}${c.againstDailyTrend ? ' (move is against it)' : ''}`);
      const trade = tradeLine(c.trade);
      if (trade) out(chalk.dim(`    ${trade}`));
    }
  }
  if (d?.quiet) out('\nNothing is moving unusually fast.');
  if (d?.asOf) out(chalk.dim(`\nas of ${d.asOf}`));
}

function fmt(n) {
  if (n === null || n === undefined) return '—'.padEnd(10);
  return String(Number(n).toPrecision(5)).padEnd(10);
}

// Relative age from a row timestamp (ISO string or epoch s/ms) → "12s ago".
function ageOf(ts) {
  const ms = typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(ts);
  if (Number.isNaN(ms)) return '';
  return formatRelative(Math.max(0, (Date.now() - ms) / 1000));
}
