/**
 * One terminal line for the current market regime (`regime?action=market`).
 * `shumi regime` prints the full sentences; `watch` and `brief` have one line.
 * Either reading can be missing. The latest day stays beside the average,
 * because the average lags a sharp move.
 */
export function regimeLine({ bitcoin, breadth, agree, stale, asOf }) {
  const btc = !bitcoin ? 'BTC trend line unavailable'
    : bitcoin.side === 'ON' ? 'BTC on its 50-day line'
    : `BTC ${Math.abs(bitcoin.distancePct).toFixed(1)}% ${bitcoin.side.toLowerCase()} its 50-day line`;
  const coins = !breadth ? 'share of coins in an uptrend unavailable'
    : `${breadth.upPctAverage}% of coins in an uptrend (${breadth.averagedDays}-day average, latest ${breadth.upPctLatest}%)`;
  const both = agree === true ? 'they agree' : agree === false ? 'they disagree' : null;
  return [btc, coins, both, stale ? `STALE, from ${asOf}` : null].filter(Boolean).join(' · ');
}
