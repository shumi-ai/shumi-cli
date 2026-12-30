import { apiGet } from '../lib/api-client.js';
import { renderOk, renderErr, spinner } from '../lib/output.js';
import { smartFormat } from '../lib/smartFormat.js';

export function registerRegimeCommand(program) {
  const regime = program
    .command('regime')
    .description('the current market regime');

  regime
    .command('market', { isDefault: true })
    // The default command also gets unknown words: `regime BTC` must fail, not answer for the whole market.
    .allowExcessArguments(false)
    .description('Bitcoin against its 50-day trend line, the share of coins in an uptrend, and whether the two agree (default)')
    .action(action('market', (d, chalk, opts) => (d?.summary ? process.stdout.write(d.summary + '\n') : smartFormat(d, chalk, opts))));

  regime
    .command('active')
    .description('open positions of the retired regime engine (closed log)')
    .action(action('active'));

  regime
    .command('signals')
    .description('past signals of the retired regime engine (closed log)')
    .action(action('signals'));

  regime
    .command('confidence')
    .description('backtest confidence of the retired regime engine (closed log)')
    .action(action('confidence'));

  regime
    .command('history')
    .argument('<symbol>', 'coin symbol')
    .description('past trades of the retired regime engine for a symbol (closed log)')
    .action(async function (symbol) {
      const opts = this.optsWithGlobals();
      const sp = spinner(`regime history for ${symbol}…`, opts);
      try {
        const env = await apiGet('regime', { action: 'history', symbol });
        sp.stop();
        renderOk(env, opts, (d, chalk) => smartFormat(d, chalk, opts));
      } catch (err) { sp.stop(); renderErr(err, opts); }
    });
}

function action(name, human = smartFormat) {
  return async function () {
    const opts = this.optsWithGlobals();
    const sp = spinner(`regime ${name}…`, opts);
    try {
      const env = await apiGet('regime', { action: name });
      sp.stop();
      renderOk(env, opts, (d, chalk) => human(d, chalk, opts));
    } catch (err) { sp.stop(); renderErr(err, opts); }
  };
}
