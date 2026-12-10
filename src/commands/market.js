import { apiGet } from '../lib/api-client.js';
import { renderOk, renderErr, spinner } from '../lib/output.js';
import { typedAction, addUniversalFlags } from '../lib/typedCmd.js';
import { withSchema } from '../lib/schema.js';
import { formatPrice, formatRelative } from '../lib/smartFormat.js';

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
    .action(typedAction({ route: 'market/fast-moves', spinner: 'fast moves…' }));
  addUniversalFlags(fastMoves);
  withSchema(fastMoves, {
    kind: 'object',
    fields: {
      status: "string — 'ok' or 'no_data' (with reason)",
      asOf: 'string (ISO time)',
      window: 'string — how the 4h/24h moves are measured',
      market: 'object<{ median4hPct, median24hPct, btc4hPct, btc24hPct, coinsUp4h, coinsDown4h, coinsTracked, flag: selloff|rally|null, perps? }>',
      sectors: 'array<sector rows with leaders>',
      movers: 'object<{ up, down }> — coin rows with move vs the market',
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
