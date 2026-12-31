import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { tmpdir } from 'os';
import { join } from 'path';
import { existsSync, rmSync, mkdtempSync, writeFileSync, mkdirSync } from 'fs';

// Force ~/.shumi/ to a tmp dir so we don't touch the developer's real keystore.
// Must happen BEFORE the wallet module imports. HOME env override is the
// least-invasive way — wallet.js reads `homedir()` at import time.
let tmpHome;

function isolateHome() {
  tmpHome = mkdtempSync(join(tmpdir(), 'shumi-wallet-test-'));
  process.env.HOME = tmpHome;
  process.env.USERPROFILE = tmpHome; // Windows compat for completeness
}

function cleanupHome() {
  if (tmpHome && existsSync(tmpHome)) {
    rmSync(tmpHome, { recursive: true, force: true });
  }
  tmpHome = null;
}

// Pre-isolate the HOME so wallet.js's `homedir()` resolves into the tmpdir
// before the dynamic import below.
isolateHome();

const wallet = await import('../../src/lib/wallet.js');
const {
  createKeystore, loadPrivateKey, readKeystoreAddress,
  hasKeystore, hasEnvKey, hasWallet, sumSpendSinceUtcMidnight, reserveSpend, releaseSpend, appendPaymentReceipt,
  __testing: { encryptKeystore, decryptKeystore, KEYSTORE_PATH },
} = wallet;

const PAYMENTS_LOG_PATH = join(tmpHome, '.shumi', 'payments.log');
const SPEND_LOG_PATH = join(tmpHome, '.shumi', 'spend.log');

describe('keystore — encrypt/decrypt round-trip', () => {
  it('encrypts then decrypts back to the same key', () => {
    const pk = '0x' + 'ab'.repeat(32);
    const ks = encryptKeystore(pk, 'correct horse battery staple', '0xPlaceholder');
    expect(ks.format).toBe('shumi-keystore-v1');
    expect(ks.kdf.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(ks.cipher.iv).toMatch(/^[0-9a-f]{24}$/);
    const back = decryptKeystore(ks, 'correct horse battery staple');
    expect(back).toBe(pk);
  });

  it('throws on wrong passphrase (AES-GCM auth tag mismatch)', () => {
    const pk = '0x' + 'cd'.repeat(32);
    const ks = encryptKeystore(pk, 'right', '0xPlaceholder');
    expect(() => decryptKeystore(ks, 'wrong')).toThrow(/Invalid passphrase|corrupted/);
  });

  it('throws on unknown format', () => {
    const ks = encryptKeystore('0x' + '11'.repeat(32), 'pass', '0xPlaceholder');
    ks.format = 'unexpected-v9';
    expect(() => decryptKeystore(ks, 'pass')).toThrow(/Unknown keystore format/);
  });
});

describe('createKeystore — fresh wallet generation', () => {
  beforeEach(() => {
    if (existsSync(KEYSTORE_PATH)) rmSync(KEYSTORE_PATH);
    delete process.env.SHUMI_X402_PRIVATE_KEY;
  });

  it('creates a valid encrypted keystore + derivable address', () => {
    expect(hasKeystore()).toBe(false);
    const address = createKeystore('long-enough-passphrase');
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(hasKeystore()).toBe(true);
    expect(readKeystoreAddress()).toBe(address);
  });

  it('rejects passphrase < 8 chars', () => {
    expect(() => createKeystore('short')).toThrow(/at least 8/);
  });

  it('refuses to overwrite an existing keystore', () => {
    createKeystore('first-pass-long');
    expect(() => createKeystore('second-pass-long')).toThrow(/already exists/);
  });

  it('loadPrivateKey requires correct passphrase', () => {
    createKeystore('the-right-passphrase');
    const pk = loadPrivateKey({ passphrase: 'the-right-passphrase' });
    expect(pk).toMatch(/^0x[0-9a-fA-F]{64}$/);
    expect(() => loadPrivateKey({ passphrase: 'wrong' })).toThrow();
  });

  it('loadPrivateKey without passphrase throws "locked"', () => {
    createKeystore('any-passphrase');
    expect(() => loadPrivateKey({})).toThrow(/locked|passphrase/i);
  });
});

describe('env-var override — SHUMI_X402_PRIVATE_KEY beats keystore', () => {
  beforeEach(() => {
    if (existsSync(KEYSTORE_PATH)) rmSync(KEYSTORE_PATH);
  });
  afterEach(() => {
    delete process.env.SHUMI_X402_PRIVATE_KEY;
  });

  it('hasEnvKey detects env var presence', () => {
    expect(hasEnvKey()).toBe(false);
    process.env.SHUMI_X402_PRIVATE_KEY = '0x' + 'ef'.repeat(32);
    expect(hasEnvKey()).toBe(true);
  });

  it('hasWallet returns true when env var set even without keystore', () => {
    process.env.SHUMI_X402_PRIVATE_KEY = '0x' + 'ef'.repeat(32);
    expect(hasKeystore()).toBe(false);
    expect(hasWallet()).toBe(true);
  });

  it('readKeystoreAddress returns env-key derived address (skips disk)', () => {
    process.env.SHUMI_X402_PRIVATE_KEY = '0x' + 'ef'.repeat(32);
    const address = readKeystoreAddress();
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it('loadPrivateKey returns env key without passphrase', () => {
    const k = '0x' + 'ef'.repeat(32);
    process.env.SHUMI_X402_PRIVATE_KEY = k;
    expect(loadPrivateKey({})).toBe(k);
  });

  it('rejects malformed env key (wrong length)', () => {
    process.env.SHUMI_X402_PRIVATE_KEY = '0xdeadbeef';
    expect(() => loadPrivateKey({})).toThrow(/32 bytes/);
  });
});

describe('sumSpendSinceUtcMidnight — daily-cap source of truth', () => {
  beforeEach(() => {
    // Ensure the parent dir exists so writeFileSync can lay down a fresh log.
    mkdirSync(join(tmpHome, '.shumi'), { recursive: true });
    if (existsSync(PAYMENTS_LOG_PATH)) rmSync(PAYMENTS_LOG_PATH);
  });

  it('returns 0 when no payments.log exists yet', () => {
    expect(sumSpendSinceUtcMidnight()).toBe(0);
  });

  it('sums today\'s receipts, with or without a transaction hash', () => {
    const today = new Date().toISOString();
    const yesterday = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
    const lines = [
      // today, settled — counts
      JSON.stringify({ ts: today, amountUsdc: '0.005', tx: '0xabc' }),
      JSON.stringify({ ts: today, amountUsdc: '0.05', tx: '0xdef' }),
      // today, no tx reported — it was still paid, so it counts
      JSON.stringify({ ts: today, amountUsdc: '0.10', tx: null }),
      // yesterday, settled — does NOT count (outside UTC-today window)
      JSON.stringify({ ts: yesterday, amountUsdc: '1.00', tx: '0x111' }),
    ].join('\n') + '\n';
    writeFileSync(PAYMENTS_LOG_PATH, lines, { mode: 0o600 });
    const total = sumSpendSinceUtcMidnight();
    // 0.005 + 0.05 + 0.10 = 0.155
    expect(total).toBeCloseTo(0.155, 6);
  });

  it('tolerates malformed lines (old format, manual edits)', () => {
    const today = new Date().toISOString();
    const lines = [
      'not-json-at-all',
      JSON.stringify({ ts: today, amountUsdc: '0.005', tx: '0xabc' }),
      '{"truncated":',
    ].join('\n') + '\n';
    writeFileSync(PAYMENTS_LOG_PATH, lines, { mode: 0o600 });
    expect(sumSpendSinceUtcMidnight()).toBeCloseTo(0.005, 6);
  });
});

describe('reserveSpend — a payment counts before it is sent', () => {
  beforeEach(() => {
    mkdirSync(join(tmpHome, '.shumi'), { recursive: true });
    for (const p of [PAYMENTS_LOG_PATH, SPEND_LOG_PATH]) rmSync(p, { recursive: true, force: true });
  });

  it('allows spend up to exactly the cap, then refuses without counting', () => {
    for (let i = 0; i < 10; i++) expect(reserveSpend('0.1', '1.00').ok).toBe(true);
    expect(reserveSpend('0.1', '1.00')).toEqual({ ok: false, id: null, spentUsdc: 1 });
    expect(sumSpendSinceUtcMidnight()).toBe(1);
  });
  it('counts a payment and its receipt once', () => {
    const { id } = reserveSpend('0.05', '1.00');
    appendPaymentReceipt({ amountUsdc: '0.05', tx: null, spendId: id });
    expect(sumSpendSinceUtcMidnight()).toBe(0.05);
  });
  it('still counts the receipt if spend.log is deleted', () => {
    const { id } = reserveSpend('0.05', '1.00');
    appendPaymentReceipt({ amountUsdc: '0.05', tx: '0x1', spendId: id });
    rmSync(SPEND_LOG_PATH);
    expect(sumSpendSinceUtcMidnight()).toBe(0.05);
  });
  it('adds receipts written by older versions', () => {
    appendPaymentReceipt({ amountUsdc: '0.98', tx: '0x1' });
    expect(reserveSpend('0.05', '1.00').ok).toBe(false);
  });
  it('gives back a payment that was never sent', () => {
    releaseSpend(reserveSpend('1', '1.00').id);
    expect(reserveSpend('1', '1.00').ok).toBe(true);
  });
  it('ignores yesterday and survives a half-written row', () => {
    const ts = new Date(Date.now() - 26 * 3600_000).toISOString();
    writeFileSync(SPEND_LOG_PATH, JSON.stringify({ id: 'old', ts, amountUsdc: '1' }) + '\n{"id":"to');
    expect(reserveSpend('1', '1.00').ok).toBe(true);
    expect(reserveSpend('0.01', '1.00').ok).toBe(false);
  });
  // Last: spend that cannot be written is remembered for the rest of the process.
  it('still holds the cap within the process when the log cannot be written', () => {
    mkdirSync(SPEND_LOG_PATH);
    expect(reserveSpend('0.6', '1.00').ok).toBe(true);
    expect(reserveSpend('0.6', '1.00').ok).toBe(false);
  });
});

afterEach(() => {
  // Don't fully cleanup — vitest runs tests in parallel and the keystore
  // path is process-scoped. Per-test rm in beforeEach handles isolation.
});

// Final cleanup at process exit
process.on('beforeExit', cleanupHome);
