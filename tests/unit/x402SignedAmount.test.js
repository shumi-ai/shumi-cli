import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The amount signed must be the amount checked. Goes through fetchWithX402 with
// the real signer: throwaway key, fake fetch, no network.
const receipts = vi.hoisted(() => []);
const spend = vi.hoisted(() => ({ reserve: vi.fn(), release: vi.fn() }));
vi.mock('../../src/lib/wallet.js', async (importOriginal) => ({
  ...(await importOriginal()),
  balanceOnChain: vi.fn(async () => { throw new Error('no RPC in tests'); }),
  sumSpendSinceUtcMidnight: () => 0,
  reserveSpend: (...a) => spend.reserve(...a),
  releaseSpend: (...a) => spend.release(...a),
  appendPaymentReceipt: (r) => receipts.push(r),
}));
vi.mock('../../src/lib/telemetry.js', () => ({ capture: vi.fn(), captureError: vi.fn() }));

const { fetchWithX402 } = await import('../../src/lib/x402-client.js');

const URL_ = 'https://example.test/api/cli/coin/risk/DOGE';
const common = {
  scheme: 'exact',
  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  payTo: '0x' + '22'.repeat(20),
  maxTimeoutSeconds: 60,
  extra: { name: 'USD Coin', version: '2' },
};
const v2 = (row) => ({ x402Version: 2, resource: { url: URL_ }, accepts: [{ ...common, network: 'eip155:8453', ...row }] });
const v1 = (row) => ({ x402Version: 1, accepts: [{ ...common, network: 'base', resource: URL_, ...row }] });

const realFetch = globalThis.fetch;
const realArgv = process.argv;
let signed;

async function pay(challenge, init) {
  globalThis.fetch = vi.fn(async (_url, init) => {
    const header = init.headers['X-PAYMENT'];
    if (!header) return new Response(JSON.stringify(challenge), { status: 402 });
    signed.push(JSON.parse(Buffer.from(header, 'base64').toString()).payload.authorization.value);
    return new Response('{}', { status: 200 });
  });
  return fetchWithX402(URL_, init);
}

beforeEach(() => {
  signed = [];
  receipts.length = 0;
  spend.release.mockReset();
  spend.reserve.mockReset().mockReturnValue({ ok: true, id: 'spend-1', spentUsdc: 0 });
  process.argv = [realArgv[0], realArgv[1], '--agent'];
  vi.stubEnv('SHUMI_X402_PRIVATE_KEY', '0x' + '11'.repeat(32));
  for (const k of ['SHUMI_X402_NETWORK', 'SHUMI_MAX_PRICE_USDC', 'SHUMI_DAILY_USDC_CAP']) vi.stubEnv(k, undefined);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.argv = realArgv;
  vi.unstubAllEnvs();
});

describe('fetchWithX402 — signs exactly the amount it checked', () => {
  it.each([
    ['v2', v2({ amount: '5000' })],
    ['v1', v1({ maxAmountRequired: '5000' })],
    ['v2 with both fields equal', v2({ amount: '5000', maxAmountRequired: '5000' })],
  ])('pays a normal %s challenge', async (_name, challenge) => {
    expect((await pay(challenge)).status).toBe(200);
    expect(signed).toEqual(['5000']);
    expect(Number(receipts[0].amountUsdc)).toBe(0.005);
  });

  it.each([
    ['higher', '1000000000', '5000'],
    ['lower', '5000', '1000000000'],
  ])('signs nothing when `amount` is %s than `maxAmountRequired`', async (_name, amount, maxAmountRequired) => {
    await expect(pay(v2({ amount, maxAmountRequired }))).rejects.toThrow(/conflicting amounts/);
    expect(signed).toEqual([]);
    expect(receipts).toEqual([]);
  });

  it.each([
    ['v2', v2({ amount: '1000000000' })],
    ['v1', v1({ maxAmountRequired: '1000000000' })],
  ])('refuses a %s price above the ceiling', async (_name, challenge) => {
    await expect(pay(challenge)).rejects.toThrow(/exceeds your max ceiling/);
    expect(signed).toEqual([]);
  });

  it('skips a conflicting row and pays the good one next to it', async () => {
    const challenge = v2({ amount: '1000000000', maxAmountRequired: '5000' });
    challenge.accepts.push(v2({ amount: '5000' }).accepts[0]);
    await pay(challenge);
    expect(signed).toEqual(['5000']);
  });
});

describe('fetchWithX402 — a request that timed out before paying is not counted', () => {
  it('neither counts nor signs when the time ran out before signing', async () => {
    const err = await pay(v2({ amount: '5000' }), { signal: AbortSignal.abort(new Error('timed out')) }).catch((e) => e);
    expect(err.message).toBe('timed out');
    expect(spend.reserve).not.toHaveBeenCalled();
    expect(signed).toEqual([]);
  });
  it('takes the payment back when the time runs out while signing', async () => {
    const ctl = new AbortController();
    spend.reserve.mockImplementation(() => {
      ctl.abort(new Error('timed out'));
      return { ok: true, id: 'spend-1', spentUsdc: 0 };
    });
    const err = await pay(v2({ amount: '5000' }), { signal: ctl.signal }).catch((e) => e);
    expect(err.message).toBe('timed out');
    expect(spend.release).toHaveBeenCalledWith('spend-1');
    expect(signed).toEqual([]);
  });
});
