import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createServer } from 'http';

// Real fetch against a loopback server, real signer with a throwaway key. Only
// the prompt, the balance read and the spend files are replaced.
const LIMIT_MS = 300;
const spend = vi.hoisted(() => ({ reserve: vi.fn(), release: vi.fn() }));
const prompt = vi.hoisted(() => ({ answerAfterMs: 0, asked: 0 }));
vi.mock('../../src/lib/wallet.js', async (importOriginal) => ({
  ...(await importOriginal()),
  balanceOnChain: vi.fn(async () => { throw new Error('no RPC in tests'); }),
  sumSpendSinceUtcMidnight: () => 0,
  reserveSpend: (...a) => spend.reserve(...a),
  releaseSpend: (...a) => spend.release(...a),
  appendPaymentReceipt: () => {},
}));
vi.mock('../../src/lib/prompt.js', () => ({
  canPrompt: () => true,
  promptHidden: vi.fn(),
  promptYesNo: async () => {
    prompt.asked += 1;
    await new Promise((r) => setTimeout(r, prompt.answerAfterMs));
    return true;
  },
}));
vi.mock('../../src/lib/telemetry.js', () => ({ capture: vi.fn(), captureError: vi.fn() }));

const { fetchWithX402 } = await import('../../src/lib/x402-client.js');

let server;
let url;
let paid;
let hang; // 'first' | 'paid' | null: the request the server never answers

beforeAll(async () => {
  server = createServer((req, res) => {
    const isPaid = Boolean(req.headers['x-payment']);
    if (isPaid) paid += 1;
    if (hang === (isPaid ? 'paid' : 'first')) return;
    res.writeHead(isPaid ? 200 : 402, { 'content-type': 'application/json' });
    res.end(JSON.stringify(isPaid ? { data: 'ok' } : {
      x402Version: 2,
      resource: { url },
      accepts: [{
        scheme: 'exact', network: 'eip155:8453', amount: '5000', payTo: '0x' + '22'.repeat(20),
        asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', maxTimeoutSeconds: 60,
        extra: { name: 'USD Coin', version: '2' },
      }],
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/api/cli/coin/risk/DOGE`;
});
afterAll(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });

const realArgv = process.argv;
beforeEach(() => {
  paid = 0;
  hang = null;
  prompt.answerAfterMs = 0;
  prompt.asked = 0;
  spend.release.mockReset();
  spend.reserve.mockReset().mockReturnValue({ ok: true, id: 'spend-1', spentUsdc: 0 });
  process.argv = [realArgv[0], realArgv[1]];
  vi.stubEnv('SHUMI_X402_PRIVATE_KEY', '0x' + '11'.repeat(32));
  for (const k of ['SHUMI_AGENT', 'SHUMI_AUTO_PAY', 'SHUMI_X402_NETWORK', 'SHUMI_MAX_PRICE_USDC', 'SHUMI_DAILY_USDC_CAP']) vi.stubEnv(k, undefined);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});
afterEach(() => { process.argv = realArgv; vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const call = () => fetchWithX402(url, { method: 'GET', timeoutMs: LIMIT_MS });

describe('fetchWithX402 — the time limit covers requests, not the prompt', () => {
  it('pays when the user answers after the limit', async () => {
    prompt.answerAfterMs = LIMIT_MS * 2;
    const res = await call();
    expect(await res.json()).toEqual({ data: 'ok' }); // the body is still readable
    expect(prompt.asked).toBe(1);
    expect(paid).toBe(1);
  });
  it('still times out when the server does not answer the first request', async () => {
    hang = 'first';
    await expect(call()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(spend.reserve).not.toHaveBeenCalled();
  });
  it('still times out on the paid request, and keeps it counted', async () => {
    hang = 'paid';
    await expect(call()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(paid).toBe(1);
    expect(spend.release).not.toHaveBeenCalled();
  });
});
