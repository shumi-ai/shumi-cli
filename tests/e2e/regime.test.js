import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execa } from 'execa';
import { createServer } from 'http';
import { resolve } from 'path';

const BIN = resolve(import.meta.dirname, '../../bin/shumi.js');
let server;
let env;
const asked = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ schemaVersion: 1, data: { summary: 'Chop: 57.4% of coins.', state: 'Chop', stale: false } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  env = { SHUMI_API_URL: `http://127.0.0.1:${server.address().port}`, SHUMI_TOKEN: 'shumi_sk_test.x', SHUMI_TELEMETRY: '0' };
});
afterAll(() => new Promise((r) => server.close(r)));

const actionFor = async (args) => {
  asked.length = 0;
  const { stdout } = await execa(BIN, [...args, '--json'], { env });
  const url = asked.find((u) => u.includes('/regime'));
  return { action: new URL(url, 'http://x').searchParams.get('action'), body: JSON.parse(stdout) };
};

describe('shumi regime', () => {
  it('asks for the current market regime by default', async () => {
    for (const args of [['regime'], ['regime', 'market']]) {
      const { action, body } = await actionFor(args);
      expect(action).toBe('market');
      expect(body.data.state).toBe('Chop');
    }
  });

  it('still reaches the retired engine log by name', async () => {
    for (const name of ['active', 'signals', 'confidence']) expect((await actionFor(['regime', name])).action).toBe(name);
    expect((await actionFor(['regime', 'history', 'BTC'])).action).toBe('history');
  });
});
