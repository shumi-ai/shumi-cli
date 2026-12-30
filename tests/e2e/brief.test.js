import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { execa } from 'execa';
import { createServer } from 'http';
import { resolve } from 'path';

const BIN = resolve(import.meta.dirname, '../../bin/shumi.js');
const REGIME = { summary: 'The two disagree.', agree: false, stale: false, asOf: '2026-12-30', bitcoin: { side: 'BELOW', distancePct: -3.7 }, breadth: { upPctAverage: 52.9, upPctLatest: 44.4, averagedDays: 5 } };
let server;
let env;
let answers;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const key = url.pathname.endsWith('/regime') ? 'regime' : url.searchParams.get('action');
    const [status, body] = answers[key] ?? [404, { error: { code: 'NOT_FOUND', message: 'no route' } }];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  env = { SHUMI_API_URL: `http://127.0.0.1:${server.address().port}`, SHUMI_TOKEN: 'shumi_sk_test.x', SHUMI_TELEMETRY: '0', NO_COLOR: '1' };
});
afterAll(() => new Promise((r) => server.close(r)));

const ok = (data) => [200, { schemaVersion: 1, data }];
const fail = (status, code) => [status, { schemaVersion: 1, error: { code, message: code } }];
beforeEach(() => {
  answers = { regime: ok(REGIME), positions: ok({ positions: [] }), outcomes: ok({ outcomes: [], summary: { total: 0 } }), state: ok({ signals: [] }) };
});
const brief = (...args) => execa(BIN, ['brief', ...args], { env, reject: false });

describe('shumi brief — a failed source is not an empty one', () => {
  it('says none only for sources that loaded', async () => {
    const body = JSON.parse((await brief('--json')).stdout).data;
    expect(body.failed).toEqual([]);
    expect(body.watch).toEqual([]);
  });
  it('names the failed fields in JSON and leaves them null', async () => {
    answers.positions = fail(400, 'UPSTREAM_4XX');
    answers.state = ok({ unexpected: true });
    const { stdout, exitCode } = await brief('--json');
    const body = JSON.parse(stdout).data;
    expect(exitCode).toBe(0);
    expect(body.failed).toEqual(['walkforwardPositions', 'watch']);
    expect(body.walkforwardPositions).toBeNull();
    expect(body.outcomes).toEqual([]);
  });
  it('fails with the login exit code when every source refuses the login', async () => {
    for (const k of Object.keys(answers)) answers[k] = fail(401, 'AUTH_REQUIRED');
    const { stdout, stderr, exitCode } = await brief('--json');
    expect(exitCode).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('AUTH_REQUIRED');
  });
});
