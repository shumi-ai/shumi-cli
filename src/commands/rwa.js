import { typedAction, addUniversalFlags } from '../lib/typedCmd.js';
import { withSchema } from '../lib/schema.js';

/**
 * Real-world assets (RWA): stocks/ETFs, metals, commodities, indices, FX traded as perps on
 * Hyperliquid builder DEXes. Thin typed commands over /api/cli/rwa/* — mirrors the coin tree.
 * Additive: does not touch `coin`, `market`, `signal`, or the `<symbol>` shortcut.
 */
export function registerRwaCommand(program) {
  const rwa = program
    .command('rwa')
    .description('real-world assets: stocks/ETFs, metals, commodities, indices, FX (perps on HL builder DEXes)')
    .action(function () { this.help(); });

  const list = rwa
    .command('list')
    .description('list real-world assets, optionally filtered by class or builder dex')
    .option('--type <type>', 'asset class: equity | etf | commodity | index | fx')
    .option('--dex <dex>', 'builder dex slug (e.g. xyz)')
    .action(typedAction({
      route: 'rwa/assets',
      query: (ctx, opts) => ({ ...(opts.type && { type: opts.type }), ...(opts.dex && { dex: opts.dex }) }),
      spinner: 'real-world assets…',
    }));
  addUniversalFlags(list);
  withSchema(list, {
    kind: 'object with array',
    fields: { count: 'number', assets: 'array<{ id, symbol, name, assetType, venue }>' },
  });

  const screener = rwa
    .command('screener')
    .description('trend and baseline rows per contract (venue) or per underlying asset')
    .option('--venue <venue>', 'builder dex / venue slug (e.g. xyz)')
    .option('--type <type>', 'asset class: equity | etf | commodity | index | fx')
    .option('--level <level>', 'venue (one row per contract) or underlying (one row per asset)')
    .option('--sort <sort>', 'openInterest (default) | volume | change24h (by changePct.b24h) | funding (not with --level underlying)')
    .option('--order <order>', 'desc (default) | asc')
    .action(typedAction({
      route: 'rwa/screener',
      query: (ctx, opts) => ({
        ...(opts.venue && { venue: opts.venue }),
        ...(opts.type && { type: opts.type }),
        ...(opts.level && { level: opts.level }),
        ...(opts.sort && { sort: opts.sort }),
        ...(opts.order && { order: opts.order }),
        // The server sends 100 rows unless told otherwise, so --top has to reach it.
        ...(opts.top > 0 && { limit: Math.min(opts.top, 1000) }),
      }),
      spinner: 'rwa screener…',
    }));
  addUniversalFlags(screener);
  screener.options.find((o) => o.long === '--top').description = 'rows to return (default 100, max 1000)';
  withSchema(screener, {
    kind: 'object with array',
    fields: { count: 'number — all matching rows', returned: 'number — rows sent', rows: 'array<{ id, symbol, assetType, venue, price, trend, baselines }> — per contract (level=venue) or per asset (level=underlying)' },
    note: 'Field names follow the upstream payload; run with --json for the exact keys.',
  });

  const lookup = rwa
    .command('lookup')
    .argument('<symbol>', 'ticker (e.g. AAPL, GOLD)')
    .description('look up a real-world asset by ticker symbol')
    .action(typedAction({
      route: (ctx) => `rwa/symbol/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `rwa ${ctx.args[0]}…`,
    }));
  addUniversalFlags(lookup);

  const asset = rwa
    .command('asset')
    .argument('<id>', 'namespaced id (e.g. xyz:AAPL, xyz:GOLD)')
    .description('look up a real-world asset by namespaced id')
    .action(typedAction({
      route: (ctx) => `rwa/asset/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `rwa ${ctx.args[0]}…`,
    }));
  addUniversalFlags(asset);

  const rwaSchema = {
    kind: 'object',
    fields: {
      id: 'string', symbol: 'string', name: 'string', assetType: 'string',
      venue: 'string', price: 'number', priceAsOf: 'string',
      trend: 'object<{ daily, weekly }>',
    },
  };
  withSchema(lookup, rwaSchema);
  withSchema(asset, rwaSchema);

  // Friendly top-level aliases for the common cases. Both resolve by ticker symbol.
  for (const [name, label] of [['stock', 'stock'], ['commodity', 'commodity']]) {
    const alias = program
      .command(name)
      .argument('<symbol>', `${label} ticker (e.g. ${name === 'stock' ? 'AAPL' : 'GOLD'})`)
      .description(`look up a ${label} (alias for \`rwa lookup\`)`)
      .action(typedAction({
        route: (ctx) => `rwa/symbol/${encodeURIComponent(ctx.args[0])}`,
        spinner: (ctx) => `${label} ${ctx.args[0]}…`,
      }));
    addUniversalFlags(alias);
    withSchema(alias, rwaSchema);
  }
}
