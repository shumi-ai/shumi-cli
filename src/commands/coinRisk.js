import { apiGet } from '../lib/api-client.js';
import { renderOk, renderErr, spinner } from '../lib/output.js';
import { typedAction, addUniversalFlags } from '../lib/typedCmd.js';
import { withSchema } from '../lib/schema.js';
import { smartFormat } from '../lib/smartFormat.js';
import { formatPercentUnits } from './funding.js';

// Backends from before mayrsascha/coinrotator-ai#512 still send who-pays fields; funding is a
// signed APR now, so --json drops them the same way --schema and multi-symbol output do.
export function withoutPayerFields(env) {
  const target = env?.data?.data ?? env?.data;
  if (target && typeof target === 'object') {
    delete target.funding_paying_side;
    delete target.funding_receiving_side;
  }
  return env;
}
import { renderCoinLookup } from '../lib/currentTrend.js';

/**
 * Registers coin subcommands: risk, sentiment, historical, by-contract, by-id, by-name, lookup.
 * Called from coin.js so the entire coin tree lives under `shumi coin`.
 */
export function registerCoinRiskCommand(coinCmd) {
  const risk = coinCmd
    .command('risk')
    .argument('<symbols...>', 'one or more coin symbols (e.g. BTC ETH SOL)')
    .description('bundled risk context: price, funding, trend, sentiment, BTC correlation')
    .action(async function (symbols) {
      const opts = this.optsWithGlobals();
      const sp = spinner(`fetching risk for ${symbols.join(', ')}…`, opts);
      try {
        const envs = await Promise.all(symbols.map((s) =>
          apiGet(`coin/risk/${encodeURIComponent(s)}`).catch((e) => ({ _error: e, _symbol: s })),
        ));
        sp.stop();
        // If every fetch failed with the same auth-class error, surface it (exit 2/3).
        const allFailed = envs.every((e) => e._error);
        if (allFailed) {
          const firstErr = envs[0]._error;
          renderErr(firstErr, opts);
          return;
        }
        // If only one symbol and no error, render as single record
        if (envs.length === 1 && !envs[0]._error) {
          renderOk(withoutPayerFields(envs[0]), opts, (data) => renderSingleRisk(data));
          return;
        }
        // Multi-symbol: render as comparison
        const rows = envs.map((env, i) => {
          if (env._error) return { symbol: symbols[i].toUpperCase(), error: env._error.message };
          const d = env.data?.data || env.data;
          return d ? {
            symbol: d.symbol,
            price: d.price,
            funding_apr: d.funding_apr,
            carry_if_long: d.carry_if_long,
            carry_if_short: d.carry_if_short,
            trend_daily: d.trend_daily,
            trend_weekly: d.trend_weekly,
            sentiment: d.sentiment_stance,
            btc_corr: d.btc_correlation,
            levels: d.levels,
          } : { symbol: symbols[i].toUpperCase(), error: 'no data' };
        });
        const aggregate = {
          schemaVersion: 1,
          data: rows,
          meta: { ts: new Date().toISOString(), route: 'coin/risk (multi)' },
        };
        renderOk(aggregate, opts, (data, chalk) => smartFormat(data, chalk, opts));
      } catch (err) { sp.stop(); renderErr(err, opts); }
    });
  addUniversalFlags(risk);
  withSchema(risk, {
    kind: 'object or array',
    fields: {
      symbol: 'string',
      price: 'number',
      funding_apr: 'number — annualized rate in percent units (7.4 = 7.4%)',
      carry_if_long: 'deterministic cost or income of a long perp position, in money per $10k',
      carry_if_short: 'deterministic cost or income of a short perp position, in money per $10k',
      trend_daily: 'string',
      trend_weekly: 'string',
      sentiment_stance: 'string',
      btc_correlation: 'number',
      levels: 'object — price levels and trade plans: as_of, price_source, context, atr14, next_support, next_resistance, stop_long, stop_short, rr_long, rr_short, plan_long, plan_short ({ entry { low, high, entry_mid }, stop { price }, take_profit { price }, rr, conviction { score } }), conviction_long, conviction_short, thin_market; a side, a field or the whole block can be { status: "unavailable", reason }; thin_market.value === true means the levels are indicative only; take_profit.projected === true means a 2R projection, not a price level',
    },
    note: 'Funding applies to perpetual positions only; spot positions have no funding. The sign of funding_apr says which side carries the cost. Single-symbol returns a flat object; multi-symbol returns an array, one row per symbol.',
  });

  addUniversalFlags(coinCmd
    .command('sentiment')
    .argument('<symbol>', 'coin symbol')
    .description('sentiment for a coin')
    .action(typedAction({
      route: (ctx) => `coin/sentiment/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `sentiment for ${ctx.args[0]}…`,
    })));

  coinCmd
    .command('historical')
    .argument('<symbol>', 'coin symbol')
    .description('historical metadata for a coin')
    .action(typedAction({
      route: (ctx) => `coin/historical/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `historical metadata for ${ctx.args[0]}…`,
    }));

  coinCmd
    .command('by-contract')
    .argument('<address>', 'contract address')
    .requiredOption('--chain <chain>', 'chain (ethereum, bsc, solana, etc.)')
    .description('look up a coin by contract address')
    .action(typedAction({
      route: (ctx) => `coin/by-contract/${encodeURIComponent(ctx.args[0])}`,
      query: (ctx, opts) => ({ chain: opts.chain }),
      spinner: (ctx) => `lookup by contract ${ctx.args[0].slice(0, 10)}…`,
    }));

  coinCmd
    .command('by-id')
    .argument('<id>', 'coin id (CoinGecko / internal)')
    .description('look up a coin by id')
    .action(typedAction({
      route: (ctx) => `coin/by-id/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `lookup by id ${ctx.args[0]}…`,
      human: renderCoinLookup,
    }));

  coinCmd
    .command('by-name')
    .argument('<name>', 'coin name')
    .description('look up a coin by name')
    .action(typedAction({
      route: (ctx) => `coin/by-name/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `lookup by name ${ctx.args[0]}…`,
      human: renderCoinLookup,
    }));

  coinCmd
    .command('lookup')
    .argument('<symbol>', 'coin symbol (typed equivalent of NLP `coin <symbol>`)')
    .description('typed coin lookup by symbol (no NLP)')
    .action(typedAction({
      route: 'coin/lookup',
      query: (ctx) => ({ symbol: ctx.args[0] }),
      spinner: (ctx) => `coin ${ctx.args[0]}…`,
      human: renderCoinLookup,
    }));

  const onchain = coinCmd
    .command('onchain')
    .argument('<symbol>', 'coin symbol')
    .description('on-chain positioning: holder concentration, creator (dev) wallet, contract safety, smart-money flow, liquidity')
    .option('--chain <chain>', 'chain (ethereum, solana, base, bsc, ...) when the coin has several')
    .option('--address <address>', 'token contract address')
    .option('--coin-id <id>', 'CoinGecko coin id, to pin the coin')
    .action(typedAction({
      route: (ctx) => `coin/onchain/${encodeURIComponent(ctx.args[0])}`,
      query: (ctx, opts) => ({
        ...(opts.chain && { chain: opts.chain }),
        ...(opts.address && { address: opts.address }),
        ...(opts.coinId && { coinId: opts.coinId }),
      }),
      spinner: (ctx) => `on-chain positioning for ${ctx.args[0]}…`,
    }));
  addUniversalFlags(onchain);
  withSchema(onchain, {
    kind: 'object',
    fields: {
      coin: 'object — { id, symbol, name }',
      chain: 'string',
      address: 'string — token contract',
      holders: 'object — { count, top10Share, botDegenShare, devTeamShare, freshWalletShare, riskShares: { insiders, bundlers, phishing, label }, creator: { address, status: holding | sold | none_held | null, balance, supplyShare, communityTakeover, priorLaunches, launchCount, serialLauncher, sales? (Solana): { complete, saleCount, firstSaleAt, lastSaleAt, largestSale, recentSales, transferOutCount, lastTransferOutAt, largestTransferOut, peakHeldShare, label } } }',
      walletTags: 'object — counts of smart, renowned, sniper, bundler, fresh, rat-trader and whale wallets',
      security: 'object — { mintRenounced, freezeRenounced, ownerRenounced, honeypot, contractVerified, blacklist, buyTax, sellTax, liquidityLockedShare, sellBlocked, flags }; null fields were not checked on that chain',
      kolTraders: 'object — known traders holding or active in the last 24h',
      pool: 'object — largest pool liquidity and age',
      provenance: 'object — source, age and status of each input',
    },
    note: 'Coins without an on-chain token return an unavailable status with a reason. holders.creator says whether the token creator still holds, has sold out (GMGN sell flag) or holds none (none_held: sold or never held); holding can mean it kept a little after selling most. On Solana, creator.sales is the creator wallet\'s own selling read from the chain: when saleCount is above 0, when it sold and each recent sale as a share of total supply (0-1) with the SOL or USD received. Never add sale shares together. A transfer out is tokens that left the wallet with no SOL, USDC or USDT coming back, not a sale. status sold with saleCount 0 means GMGN marks the wallet as sold out but no such sale was found: claim neither. complete false means only the newest transactions were read: say at least. No sales field means sales were not read, never that there were none. serialLauncher marks a creator with 20+ tokens created (a launch bot). riskShares.phishing is address-poisoning dust, not a rug signal. Shares a rate-limited upstream.',
  });

  const positioning = coinCmd
    .command('positioning')
    .argument('<symbol>', 'coin symbol')
    .description("are longs crowded? share of accounts long on Binance, Bybit and OKX, against the coin's usual 30-day range")
    .option('--coin-id <id>', 'CoinGecko coin id, to pin the coin when a ticker is shared')
    .action(typedAction({
      route: (ctx) => `coin/positioning/${encodeURIComponent(ctx.args[0])}`,
      query: (ctx, opts) => ({ ...(opts.coinId && { coinId: opts.coinId }) }),
      spinner: (ctx) => `positioning for ${ctx.args[0]}…`,
      human: renderPositioning,
    }));
  addUniversalFlags(positioning);
  withSchema(positioning, {
    kind: 'object',
    fields: {
      status: 'string — ok | partial (some venues failed) | unavailable (every venue failed) | not_listed (no venue has a perp for this coin; when otherAsset is not empty, the perps on this ticker belong to another coin)',
      symbol: 'string',
      summary: 'string — the answer in words: how each venue compares with its own past 30 days, then the figures',
      asOf: 'string — ISO time of the newest reading',
      readings: 'array<{ id, venue, label, longPct, shortPct, asOf, longPct24hAgo, contract, usual?, vsUsual? }> — one per series; longPct and shortPct in percent units (70.8 = 70.8%); longPct24hAgo is null when no point near 24h earlier; contract is the USDT perp read on Binance and Bybit (e.g. BTCUSDT, 1000PEPEUSDT, SHIB1000USDT), and "<SYMBOL> contracts" on OKX, whose figure covers every OKX contract on the coin; usual is { low, high, days }, where this long share sat for 80% of the past 30 days, and vsUsual is higher | normal | lower (higher or lower only at 2 or more points outside usual); Binance all accounts, Binance top traders by position size and Bybit carry them',
      lines: 'array<string> — one ready-to-quote line per reading, e.g. "BTC long share: 70.8% (Binance, all accounts, 09:59 UTC; 24h ago 68.0%)"',
      unavailable: 'array<{ label, reason }> — series that failed or had no point in the last 30 minutes',
      notListed: 'array<string> — labels whose venue does not list the contract',
      otherAsset: 'array<{ venue, venuePrice, coinPrice, note }> — venues whose perp on this ticker is another coin',
      howToUse: 'string — how to quote the lines',
    },
    note: "Labels: 'Binance, all accounts', 'Binance, top traders by account', 'Binance, top traders by position size', 'Bybit, all accounts', 'OKX, all accounts'. The label says what is counted: all accounts counts accounts, top traders by position size weighs positions. Lead with summary. Most accounts are long most of the time, so never call a coin crowded from longPct alone. Never average across venues or labels. A share of accounts long says nothing about which side pays funding.",
  });

  const quoteTrends = coinCmd
    .command('quote-trends')
    .argument('<symbol>', 'coin symbol')
    .description('trend on each quote leg (USD, BTC, ETH) per interval')
    .option('--coin-id <id>', 'CoinGecko coin id, to pin the coin')
    .option('--intervals <list>', 'comma-separated intervals (e.g. 1d,1w)')
    .action(typedAction({
      route: (ctx) => `coin/quote-trends/${encodeURIComponent(ctx.args[0])}`,
      query: (ctx, opts) => ({
        ...(opts.coinId && { coinId: opts.coinId }),
        ...(opts.intervals && { intervals: opts.intervals }),
      }),
      spinner: (ctx) => `quote-leg trends for ${ctx.args[0]}…`,
    }));
  addUniversalFlags(quoteTrends);
  withSchema(quoteTrends, {
    kind: 'object',
    fields: {
      symbol: 'string',
      legs: 'object<{ USD, BTC, ETH }> — per leg, per interval: trend (UP | HODL | DOWN) and since',
    },
    note: 'Field names follow the upstream payload; run with --json for the exact keys.',
  });
}

/** Human view of coin positioning: the answer in words, then one row per reading. */
export function renderPositioning(data) {
  const d = data?.data && !Array.isArray(data.data) && data.data.status ? data.data : data;
  const out = [];
  const readings = Array.isArray(d?.readings) ? d.readings : [];
  const others = (Array.isArray(d?.otherAsset) ? d.otherAsset : []).map((o) => o?.note).filter(Boolean);
  if (readings.length) {
    if (d.summary) out.push(d.summary, '');
    const pct = (v) => (Number.isFinite(v) ? `${v.toFixed(1)}%` : '-');
    // A new perp has fewer than 30 days; the summary names the same number.
    const days = readings.map((r) => r.usual?.days).filter(Number.isFinite);
    const rows = [
      ['', 'Long now', '24h ago', days.length ? `Usual, ${Math.min(...days)} days` : 'Usual'],
      ...readings.map((r) => [r.label, pct(r.longPct), pct(r.longPct24hAgo), r.usual ? `${r.usual.low.toFixed(1)}-${r.usual.high.toFixed(1)}%` : '-']),
    ];
    const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
    for (const row of rows) out.push(row.map((c, i) => (i ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join('  '));
  } else if (others.length) out.push(`${d.symbol || 'This coin'}: no long share for this coin.`);
  else if (d?.status === 'not_listed') out.push(`${d.symbol || 'This coin'}: no futures contract on Binance, Bybit or OKX.`);
  else out.push('No positioning readings.');
  const unavailable = (Array.isArray(d?.unavailable) ? d.unavailable : []).map((u) => u?.label).filter(Boolean);
  if (unavailable.length) out.push(`unavailable: ${unavailable.join('; ')}`);
  const notListed = Array.isArray(d?.notListed) ? d.notListed.filter(Boolean) : [];
  if (notListed.length && readings.length) out.push(`not listed: ${notListed.join('; ')}`);
  out.push(...others);
  process.stdout.write(out.join('\n') + '\n');
}

export function renderSingleRisk(envelope) {
  const d = envelope?.data?.data || envelope?.data || envelope;
  if (!d) return process.stdout.write('No data.\n');
  const lines = [
    ['symbol',          d.symbol],
    ['price',           d.price],
    ['funding APR',     formatPercentUnits(d.funding_apr)],
    ['carry if long',   d.carry_if_long],
    ['carry if short',  d.carry_if_short],
    ['trend (daily)',   `${d.trend_daily || '—'} since ${d.trend_daily_since || '—'}`],
    ['trend (weekly)',  `${d.trend_weekly || '—'} since ${d.trend_weekly_since || '—'}`],
    ['sentiment',       d.sentiment_stance],
    ['BTC corr',        d.btc_correlation],
  ];
  for (const [k, v] of lines) process.stdout.write(`${k.padEnd(16)} ${v ?? '—'}\n`);
  const lv = levelsSummary(d.levels);
  if (lv) process.stdout.write(`${'levels'.padEnd(16)} ${lv}\n`);
  if (d.sentiment_summary) process.stdout.write(`\nsummary: ${d.sentiment_summary}\n`);
}

const lvNum = (n) => (typeof n === 'number' && Number.isFinite(n) ? String(Number(n.toPrecision(5))) : null);
const isUnavailable = (x) => x?.status === 'unavailable';
const lvPrice = (x) => (isUnavailable(x) ? null : lvNum(x?.price ?? x));

/** One trade plan as `label entry … stop … tp … R:R … n/10`; null when there is no plan. */
export function planLine(label, plan) {
  if (!plan || isUnavailable(plan)) return null;
  const lo = lvNum(plan.entry?.low);
  const hi = lvNum(plan.entry?.high);
  const parts = [];
  if (lo && hi) parts.push(`entry ${lo}-${hi}`);
  const stop = lvPrice(plan.stop);
  if (stop) parts.push(`stop ${stop}`);
  const tp = lvPrice(plan.take_profit);
  if (tp) parts.push(plan.take_profit?.projected ? `tp ${tp} (2R projection)` : `tp ${tp}`);
  const rr = lvNum(plan.rr?.value ?? plan.rr);
  if (rr) parts.push(`R:R ${rr}`);
  const score = plan.conviction?.score;
  if (typeof score === 'number') parts.push(`${score}/10`);
  return parts.length ? `${label} ${parts.join(' ')}` : null;
}

/** One-line levels/plan summary for the single-symbol human view; null when absent. */
export function levelsSummary(levels) {
  if (!levels || typeof levels !== 'object') return null;
  if (isUnavailable(levels)) return `unavailable (${levels.reason || 'no data'})`;
  const parts = [];
  const sup = lvPrice(levels.next_support);
  const res = lvPrice(levels.next_resistance);
  if (sup) parts.push(`support ${sup}`);
  if (res) parts.push(`resistance ${res}`);
  for (const p of [planLine('long', levels.plan_long), planLine('short', levels.plan_short)]) if (p) parts.push(p);
  if (!parts.length) return null;
  const thin = levels.thin_market;
  const indicative = thin && (thin.value === true || thin.thin === true)
    ? `  (indicative only: ${thin.reason || 'thin market'})` : '';
  return parts.join(' | ') + indicative + '  (--json for the full block)';
}
