import { typedAction, addUniversalFlags } from '../lib/typedCmd.js';
import { withSchema } from '../lib/schema.js';

/**
 * Typed category commands.
 * `shumi category` (no args) → list all categories.
 * `shumi category info <name>` → metadata for one category.
 * `shumi category coins <name>` → coins in a category.
 * `shumi category sentiment <name>` → sentiment for a category.
 */
export function registerCategoryCommand(program) {
  const cat = program
    .command('category')
    .description('category data (list, info, coins, sentiment)')
    .action(typedAction({ route: 'category/list', spinner: 'categories…' }));

  cat.command('list')
    .description('list all categories')
    .action(typedAction({ route: 'category/list', spinner: 'categories…' }));

  cat.command('info')
    .argument('<name>', 'category name')
    .description('metadata for a category')
    .action(typedAction({
      route: (ctx) => `category/info/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `category info ${ctx.args[0]}…`,
    }));

  cat.command('coins')
    .argument('<name>', 'category name')
    .description('coins in a category')
    .action(typedAction({
      route: (ctx) => `category/coins/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `category coins ${ctx.args[0]}…`,
    }));

  cat.command('sentiment')
    .argument('<name>', 'category name')
    .description('sentiment for a category')
    .action(typedAction({
      route: (ctx) => `category/sentiment/${encodeURIComponent(ctx.args[0])}`,
      spinner: (ctx) => `category sentiment ${ctx.args[0]}…`,
    }));

  const perf = cat.command('performance')
    .description('category performance ranking over 7/14/30 days')
    .option('--days <n>', 'window in days: 7, 14 or 30 (default 7)')
    .option('--view <view>', 'sectors (curated) or all')
    .option('--order <order>', 'best or worst first')
    .option('--limit <n>', 'rows to return')
    .action(typedAction({
      route: 'category/performance',
      query: (ctx, opts) => ({
        ...(opts.days && { days: opts.days }),
        ...(opts.view && { view: opts.view }),
        ...(opts.order && { order: opts.order }),
        ...(opts.limit && { limit: opts.limit }),
      }),
      spinner: 'category performance…',
    }));
  addUniversalFlags(perf);
  withSchema(perf, {
    kind: 'object with array',
    fields: {
      days: 'number — window',
      categories: 'array<{ name, performance pct over the window, coin count }> — ordered by --order',
    },
    note: 'Field names follow the upstream payload; run with --json for the exact keys.',
  });
}
