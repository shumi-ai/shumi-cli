import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerCommands } from '../../src/index.js';
import { buildManifest } from '../../src/lib/manifest.js';

/**
 * Surface parity guard (mayrsascha/coinrotator-ai docs/specs/surface-parity.md).
 *
 * tests/fixtures/manifest.json is a copy of coinrotator-ai's docs/manifest.snapshot.json.
 * Refresh it with `yarn manifest:sync` (it reads coinrotator-ai main, so it only carries
 * new routes once the surface-parity PR there has landed). Every route whose
 * `surfaces.cli` is a string must resolve to a command in the same data
 * `shumi commands --json` emits: 'coin risk', or 'market prices --baselines' for a flag.
 * `{ exempt }` and `{ pending }` entries are skipped and listed.
 */

const fixture = JSON.parse(readFileSync(new URL('../fixtures/manifest.json', import.meta.url), 'utf8'));

function buildCommandTree() {
  const program = new Command();
  program.name('shumi').version('0.0.0');
  program.option('--json').option('--agent').option('--fields <list>').option('--top <n>');
  registerCommands(program);
  return buildManifest(program).commands;
}

/** Returns null when `name` resolves, else a short reason. */
export function resolveCliName(commands, name) {
  const [path, flag, ...extra] = name.trim().split(/\s+--/);
  const words = path.split(/\s+/);
  let level = commands;
  let node = null;
  for (const w of words) {
    node = (level || []).find((c) => c.name === w);
    if (!node) return `no command "${w}"`;
    level = node.subcommands;
  }
  if (extra.length) return 'more than one flag';
  if (flag) {
    const flagName = `--${flag.split(/\s+/)[0]}`;
    const has = node.options.some((o) => o.flags.split(/[\s,|]+/).includes(flagName));
    if (!has) return `command "${path}" has no flag ${flagName}`;
  }
  return null;
}

describe('surface parity: manifest.surfaces.cli resolves against the CLI', () => {
  const commands = buildCommandTree();
  const entries = fixture.routes.map((r) => ({ path: r.path, cli: r.surfaces?.cli }));

  it('every route declares surfaces.cli', () => {
    const missing = entries.filter((e) => e.cli === undefined || e.cli === '').map((e) => e.path);
    expect(missing, `routes without surfaces.cli:\n  ${missing.join('\n  ')}`).toEqual([]);
  });

  it('every string surfaces.cli resolves to a registered command (and flag)', () => {
    const skipped = entries.filter((e) => e.cli && typeof e.cli === 'object');
    if (skipped.length) {
      const lines = skipped.map((e) => `  ${e.path}: ${e.cli.exempt ? `exempt (${e.cli.exempt})` : `pending (${e.cli.pending})`}`);
      console.info(`surface parity: ${skipped.length} route(s) skipped\n${lines.join('\n')}`);
    }
    const unresolved = entries
      .filter((e) => typeof e.cli === 'string')
      .map((e) => ({ ...e, reason: resolveCliName(commands, e.cli) }))
      .filter((e) => e.reason);
    const message = unresolved.length
      ? `${unresolved.length} manifest route(s) name a CLI command that does not exist:\n` +
        unresolved.map((e) => `  ${e.path} -> "${e.cli}" (${e.reason})`).join('\n') +
        '\nAdd the command, or fix the name in the manifest.'
      : '';
    expect(unresolved, message).toEqual([]);
  });

  it('coin risk rows carry levels in multi-symbol output', async () => {
    const risk = commands.find((c) => c.name === 'coin').subcommands.find((c) => c.name === 'risk');
    expect(risk.output.fields.levels).toBeDefined();
  });
});
