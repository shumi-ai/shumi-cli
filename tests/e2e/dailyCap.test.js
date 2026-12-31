import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execa } from 'execa';
import { createServer } from 'http';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

// Real binary, throwaway key, fake server on loopback. The server counts every
// signature it receives: that, not what the CLI reports, is what could be spent.
const BIN = resolve(import.meta.dirname, '../../bin/shumi.js');
let server;
let base;
let home;
let received;
let paidStatus;

beforeAll(async () => {
  server = createServer((req, res) => {
    const paid = req.headers['x-payment'];
    if (paid) received.push(JSON.parse(Buffer.from(paid, 'base64').toString()).payload.authorization.value);
    res.writeHead(paid ? paidStatus : 402, { 'content-type': 'application/json' });
    // No payment-response header: the CLI never learns a transaction hash.
    res.end(JSON.stringify(paid ? { schemaVersion: 1, data: {} } : {
      x402Version: 2,
      resource: { url: `${base}${req.url}` },
      accepts: [{
        scheme: 'exact', network: 'eip155:8453', amount: '50000', payTo: '0x' + '22'.repeat(20),
        asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', maxTimeoutSeconds: 60,
        extra: { name: 'USD Coin', version: '2' },
      }],
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'shumi-cap-test-')); received = []; paidStatus = 200; });
afterEach(() => rmSync(home, { recursive: true, force: true }));

const run = (cap, ...args) => execa(BIN, [...args, '--agent'], {
  reject: false,
  env: {
    HOME: home, USERPROFILE: home, SHUMI_API_URL: base, SHUMI_TOKEN: 'shumi_sk_test.x', SHUMI_TELEMETRY: '0',
    SHUMI_NO_UPDATE_NOTIFIER: '1', SHUMI_X402_PRIVATE_KEY: '0x' + '11'.repeat(32),
    SHUMI_BASE_RPC_URL: 'http://127.0.0.1:9', SHUMI_DAILY_USDC_CAP: cap,
  },
});

describe('daily cap — $0.05 a call', () => {
  it('holds for the parallel requests of one command', async () => {
    await run('0.10', 'brief'); // four requests at once
    expect(received).toEqual(['50000', '50000']);
  }, 30000);

  it('holds across commands running at the same time', async () => {
    await Promise.all(Array.from({ length: 5 }, () => run('0.10', 'regime')));
    // Never more than the cap allows; at least one gets through.
    expect(received.length).toBeGreaterThan(0);
    expect(received.length).toBeLessThanOrEqual(2);
  }, 60000);

  it.each([200, 402, 500])('counts a payment the server answered with %s and no transaction hash', async (status) => {
    paidStatus = status;
    await run('0.05', 'regime');
    const second = await run('0.05', 'regime');
    expect(received).toEqual(['50000']);
    expect(second.exitCode).toBe(3);
    expect(second.stdout + second.stderr).toContain('Daily cap reached');
  }, 30000);
});
