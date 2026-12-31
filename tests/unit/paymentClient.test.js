import { describe, it, expect } from 'vitest';
import { createPaymentClient } from '../../src/lib/wallet.js';
import { KNOWN_ASSETS } from '../../src/lib/x402-chains.js';

// Throwaway key, no network: signing is local.
const KEY = '0x' + '11'.repeat(32);
const base = { scheme: 'exact', payTo: '0x' + '22'.repeat(20), maxTimeoutSeconds: 60, extra: { name: 'USD Coin', version: '2' } };
const sign = (x402Version, row, approved = 2000000n) =>
  createPaymentClient(KEY, approved).createPaymentPayload({ x402Version, accepts: [{ ...base, ...row }], resource: { url: 'https://x/y' } });

// The price ceiling is the user's (SHUMI_MAX_PRICE_USDC), so the package's own $1 limit must not apply.
describe('createPaymentClient — signs what the CLI has already approved', () => {
  const tokens = Object.entries(KNOWN_ASSETS).flatMap(([id, assets]) => Object.keys(assets).map((asset) => [`eip155:${id}`, asset]));

  it.each(tokens)('signs $2 on %s', async (network, asset) => {
    const { payload } = await sign(2, { network, asset, amount: '2000000' });
    expect(payload.authorization.value).toBe('2000000');
    expect(payload.signature).toMatch(/^0x/);
  });
  it('signs $2 on the v1 Base row', async () => {
    const { payload } = await sign(1, { network: 'base', asset: Object.keys(KNOWN_ASSETS[8453])[0], maxAmountRequired: '2000000' });
    expect(payload.authorization.value).toBe('2000000');
  });
  it.each(tokens)('refuses more than the approved amount on %s', async (network, asset) => {
    await expect(sign(2, { network, asset, amount: '5001' }, 5000n)).rejects.toThrow(/spendControls/);
  });
  it('refuses more than the approved amount on the v1 Base row', async () => {
    const row = { network: 'base', asset: Object.keys(KNOWN_ASSETS[8453])[0], maxAmountRequired: '5001' };
    await expect(sign(1, row, 5000n)).rejects.toThrow(/spendControls/);
  });
  it('refuses to sign when no amount was approved', async () => {
    const row = { ...base, network: 'eip155:8453', asset: Object.keys(KNOWN_ASSETS[8453])[0], amount: '1' };
    await expect(createPaymentClient(KEY).createPaymentPayload({ x402Version: 2, accepts: [row], resource: { url: 'https://x/y' } }))
      .rejects.toThrow(/maxAmountPerPayment/);
  });
  it('still refuses a token the CLI does not know', async () => {
    await expect(sign(2, { network: 'eip155:8453', asset: '0x4200000000000000000000000000000000000006', amount: '5000' })).rejects.toThrow(/spendControls/);
  });
});
