import chalk from 'chalk';
import { apiGet } from '../lib/api-client.js';
import { renderOk, renderErr, spinner, resolveMode } from '../lib/output.js';
import { withSchema } from '../lib/schema.js';
import { getToken } from '../lib/config.js';
import { regimeLine } from '../lib/regimeLine.js';

/**
 * `shumi brief` (alias `digest`) — a one-screen, severity-ordered trader
 * digest, porting the Telegram bot's morning-brief format to the terminal:
 *
 *   REGIME  → SUMMARY  → open positions  → recent exits  → pending watch
 *
 * Fan-out (parallel, skip-on-fail like `dashboard`): market regime +
 * walkforward positions (open) + walkforward outcomes (closed) + futures
 * state (pending signals). A section that fails says so, because "none" would
 * read as an answer; the brief never blocks on one bad upstream. When every
 * source fails (an expired login, no network) the command fails with that error.
 *
 * Typed surface, so it needs auth. Anon callers get a clear login hint
 * instead of a wall of AUTH_REQUIRED errors.
 *
 * Field shapes verified against coinrotator-ai source:
 *   regime/market         → { summary, agree, bitcoin, breadth, asOf, stale }
 *   walkforward/positions → { positions:[{symbol,direction,entryPrice,currentPrice,holdDays}], meta }
 *   walkforward/outcomes  → { outcomes:[{symbol,direction,entryPrice,exitPrice,returnPct,holdDays,exitReason,exitDate}], summary:{total,wins,losses,winRate} }
 *   futures/state     → { signals:[{asset,direction,regime,conviction,signalType,resolvedAt,lastSeenAt}], meta }
 */
const WATCH_FRESH_DAYS = 7; // a signal not seen for longer is no longer something to watch
const NOT_LOADED = chalk.yellow('could not load');

export function registerBriefCommand(program) {
  program
    .command('brief')
    .alias('digest')
    .description('one-screen trader digest (market regime, positions, exits, pending watch)')
    .option('--exits <n>', 'number of recent exits to show', '5')
    .option('--watch <n>', 'number of pending watch signals to show', '5')
    .action(async function () {
      const opts = this.optsWithGlobals();
      const mode = resolveMode(opts);

      if (!getToken()) {
        const err = {
          status: 401,
          body: { error: { code: 'AUTH_REQUIRED', message: 'brief reads your tracked positions — run: shumi login (or set SHUMI_TOKEN)' } },
        };
        renderErr(err, opts);
        process.exitCode = 2;
        return;
      }

      const sp = spinner('building brief…', opts);
      try {
        const [regimeRes, wfPosRes, wfOutRes, futRes] = await Promise.allSettled([
          apiGet('regime', { action: 'market' }),
          apiGet('walkforward', { action: 'positions' }),
          apiGet('walkforward', { action: 'outcomes' }),
          apiGet('futures', { action: 'state' }),
        ]);
        sp.stop();

        const results = [regimeRes, wfPosRes, wfOutRes, futRes];
        if (results.every((r) => r.status === 'rejected')) throw regimeRes.reason;

        // null = could not load, [] = loaded and empty.
        const body = (r) => (r.status === 'fulfilled' ? r.value.data : null);
        const list = (v) => (Array.isArray(v) ? v : null);
        const data = {
          regime: body(regimeRes) ?? null,
          walkforwardPositions: list(body(wfPosRes)?.positions),
          outcomes: list(body(wfOutRes)?.outcomes),
          outcomesSummary: body(wfOutRes)?.summary ?? null,
          watch: list(body(futRes)?.signals),
        };
        data.failed = ['regime', 'walkforwardPositions', 'outcomes', 'watch'].filter((k) => data[k] === null);

        if (mode.json) {
          renderOk({ schemaVersion: 1, data, meta: { ts: new Date().toISOString(), route: 'brief' } }, opts);
          return;
        }

        renderHuman(data, { exits: clampInt(opts.exits, 5), watch: clampInt(opts.watch, 5) });
      } catch (err) {
        sp.stop();
        renderErr(err, opts);
      }
    });
}

export function registerBriefSchema(program) {
  withSchema(program.commands.find((c) => c.name() === 'brief'), {
    kind: 'object',
    fields: {
      regime: 'object — current market regime { summary, agree, bitcoin, breadth, asOf, stale }',
      walkforwardPositions: 'array — open walkforward positions [{symbol,direction,entryPrice,currentPrice,holdDays}]',
      outcomes: 'array — recently closed trades [{symbol,direction,returnPct,holdDays,exitReason,exitDate}]',
      outcomesSummary: 'object — { total, wins, losses, winRate }',
      watch: 'array — unresolved and past futures signals [{asset,direction,regime,conviction,signalType,lastSeenAt,resolvedAt}]; check lastSeenAt, old ones are included',
      failed: 'array — names of the fields above that could not be loaded; those are null, an empty array means nothing to show',
    },
  });
}

// ───────── rendering ─────────

function renderHuman(d, limits) {
  const ts = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  out('\n');
  out(chalk.bold('  shumi brief') + chalk.dim(' · ' + ts) + '\n');
  out(chalk.dim('  ' + '─'.repeat(58)) + '\n');

  out('\n');
  out('  ' + chalk.dim('REGIME   ') + (d.regime?.summary ? regimeLine(d.regime) : NOT_LOADED) + '\n');

  // SUMMARY line — counts only: no win rate, a handful of closed trades proves nothing
  const openPositions = d.walkforwardPositions ?? [];
  const { fresh: watchActive, newest: watchNewest } = splitWatch(d.watch);
  const sum = d.outcomesSummary;
  // Only what loaded is counted: "0 open" for a failed source would be a false reading.
  const counts = [
    d.walkforwardPositions && `${chalk.bold(openPositions.length)} open`,
    d.watch && `${chalk.bold(watchActive.length)} watching`,
    sum && `${sum.total ?? '?'} closed`,
  ].filter(Boolean);
  out('\n');
  out('  ' + chalk.dim('SUMMARY  ') + (counts.join(' · ') || NOT_LOADED) + '\n');

  // POSITIONS — open, with entry→current and computed P&L%
  out('\n');
  out(chalk.dim('  📍 POSITIONS') + emptyNote(d.walkforwardPositions, openPositions) + '\n');
  for (const p of openPositions) {
    out('  ' + positionLine(p) + '\n');
  }

  // EXITS — recent closed trades
  const exits = (d.outcomes ?? []).slice().sort(byExitDateDesc).slice(0, limits.exits);
  out('\n');
  out(chalk.dim('  ⚠ RECENT EXITS') + emptyNote(d.outcomes, exits) + '\n');
  for (const e of exits) {
    out('  ' + exitLine(e) + '\n');
  }

  // WATCH — pending signals
  const watch = watchActive.slice(0, limits.watch);
  out('\n');
  out(chalk.dim('  🔮 WATCH') + emptyNote(d.watch, watch, watchNewest ? `none seen in the last ${WATCH_FRESH_DAYS} days; newest was ${watchNewest}` : 'none') + '\n');
  for (const w of watch) {
    out('  ' + watchLine(w) + '\n');
  }

  out('\n');
  out(chalk.dim('  ' + '─'.repeat(58)) + '\n');
  out('  ' + chalk.dim('signal entries, not portfolio instructions · shumi signal <sym> for detail') + '\n\n');
}

// What follows a section title that has no rows: nothing to show, or a source that failed.
function emptyNote(loaded, rows, none = 'none') {
  if (loaded === null) return '  ' + NOT_LOADED;
  return rows.length ? '' : chalk.dim(`  (${none})`);
}

function positionLine(p) {
  const dir = dirGlyph(p?.direction);
  const sym = String(p?.symbol ?? '?').toUpperCase().padEnd(7);
  const pct = pnlPct(p?.entryPrice, p?.currentPrice, p?.direction);
  const move =
    p?.currentPrice != null
      ? `${fmtPrice(p.entryPrice)} → ${fmtPrice(p.currentPrice)}  ${pnlColor(pct)}`
      : `${fmtPrice(p.entryPrice)} ${chalk.dim('(no live price)')}`;
  const held = Number.isFinite(Number(p?.holdDays)) ? chalk.dim(` ${p.holdDays}d`) : '';
  return `${dir} ${chalk.bold(sym)} ${move}${held}`;
}

function exitLine(e) {
  const dir = dirGlyph(e?.direction);
  const sym = String(e?.symbol ?? '?').toUpperCase().padEnd(7);
  const pct = Number(e?.returnPct);
  const ret = Number.isFinite(pct) ? pnlColor(pct) : chalk.dim('—');
  const held = Number.isFinite(Number(e?.holdDays)) ? chalk.dim(`${e.holdDays}d`) : '';
  const reason = e?.exitReason ? chalk.dim(` ${e.exitReason}`) : '';
  const closed = e?.exitDate ? chalk.dim(` · closed ${String(e.exitDate).slice(0, 10)}`) : '';
  return `${dir} ${chalk.bold(sym)} ${ret} ${held}${reason}${closed}`;
}

function watchLine(w) {
  const dir = w?.direction ? dirGlyph(w.direction) + ' ' : '';
  const sym = String(w?.asset ?? '?').toUpperCase().padEnd(7);
  const kind = w?.signalType ? chalk.dim(w.signalType) : '';
  const regime = w?.regime ? chalk.dim(` · ${w.regime}`) : '';
  const conv = w?.conviction ? ` · ${w.conviction}` : '';
  return `${dir}${chalk.bold(sym)} ${kind}${regime}${conv}`;
}

// ───────── helpers ─────────

// Open signals seen lately, and the day the newest open one was seen. --json keeps them all, dated.
function splitWatch(signals, now = Date.now()) {
  const open = (signals ?? []).filter((s) => s && !s.resolvedAt);
  const seen = (s) => Date.parse(s.lastSeenAt);
  const newest = Math.max(...open.map(seen).filter(Number.isFinite));
  return {
    fresh: open.filter((s) => now - seen(s) <= WATCH_FRESH_DAYS * 86_400_000),
    newest: Number.isFinite(newest) ? new Date(newest).toISOString().slice(0, 10) : null,
  };
}

// P&L% computed from entry/current/direction — robust regardless of how the
// upstream encodes unrealizedPnl (absolute vs percent).
function pnlPct(entry, current, direction) {
  if (entry == null || current == null) return null; // Number(null) === 0 would read as -100%
  const e = Number(entry);
  const c = Number(current);
  if (!Number.isFinite(e) || !Number.isFinite(c) || e === 0) return null;
  const raw = ((c - e) / e) * 100;
  return String(direction).toLowerCase() === 'short' ? -raw : raw;
}

function pnlColor(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return chalk.dim('—');
  const n = Number(pct);
  const s = `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
  return n >= 0 ? chalk.green(s) : chalk.red(s);
}

function dirGlyph(direction) {
  const d = String(direction ?? '').toLowerCase();
  if (d === 'long') return chalk.green('▲');
  if (d === 'short') return chalk.red('▼');
  return chalk.dim('•');
}

function fmtPrice(p) {
  if (p === null || p === undefined || Number.isNaN(Number(p))) return '—';
  const n = Number(p);
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 1) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return '$' + n.toPrecision(4);
}

function byExitDateDesc(a, b) {
  return String(b?.exitDate ?? '').localeCompare(String(a?.exitDate ?? ''));
}

function clampInt(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 50) : dflt;
}

function out(s) {
  process.stdout.write(s);
}

// Exposed for unit tests. Not part of the public CLI surface.
export const __test = { pnlPct, fmtPrice, dirGlyph, clampInt, byExitDateDesc, positionLine, exitLine, watchLine, splitWatch, renderHuman };
