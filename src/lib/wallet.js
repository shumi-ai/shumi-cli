/**
 * x402 payment wallet management.
 *
 * Two modes, picked at signer-creation time:
 *
 *   1. **Env-var override** — `SHUMI_X402_PRIVATE_KEY=0x...`
 *      Wins over the keystore. Designed for agents, CI, and `npx awal`-style
 *      ephemeral invocations. No interactive prompts; no on-disk state.
 *
 *   2. **Local keystore** — `~/.shumi/wallet.json`, 0600
 *      Passphrase-encrypted via scrypt + AES-256-GCM. Standard pattern for
 *      funded-spending CLIs (Foundry, Hardhat). Custom format because
 *      Ethereum's Web3 Secret Storage v3 carries unnecessary complexity
 *      (KDF variants, MAC schemes) for a single-key single-user CLI.
 *
 * Future Phase 2.5: optionally back the signer with Dynamic Server Wallets
 * (provisioned per logged-in user, signs via Dynamic API) so users don't
 * have to manage a passphrase. Out of scope today — Server Wallets require
 * per-user provisioning flow + Dynamic API integration.
 *
 * The address derivation, signing, and on-chain reads all go through viem.
 */

import { homedir } from 'os';
import { join } from 'path';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'fs';
import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'crypto';
import { privateKeyToAccount } from 'viem/accounts';
import { createWalletClient, createPublicClient, http, formatUnits } from 'viem';
import { base } from 'viem/chains';
import { x402Client } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm';
import { ExactEvmSchemeV1 } from '@x402/evm/v1';
import { chainForNetwork, rpcUrlFor, getTokenBalance, getTokenMeta, KNOWN_ASSETS } from './x402-chains.js';

const CONFIG_DIR = join(homedir(), '.shumi');
const KEYSTORE_PATH = join(CONFIG_DIR, 'wallet.json');
const PAYMENTS_LOG_PATH = join(CONFIG_DIR, 'payments.log');
const SPEND_LOG_PATH = join(CONFIG_DIR, 'spend.log');

const KEYSTORE_FORMAT = 'shumi-keystore-v1';
const KDF_N = 32768;     // scrypt CPU/mem cost — ~50ms on a recent laptop
const KDF_R = 8;
const KDF_P = 1;
const KEY_LEN = 32;       // 256 bits for AES-256
const SALT_LEN = 16;
const IV_LEN = 12;        // GCM standard

// USDC on Base — Coinbase canonical address. Same constant the server uses.
export const USDC_ADDRESS_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const USDC_DECIMALS = 6;

const ERC20_BALANCE_ABI = [{
  type: 'function',
  name: 'balanceOf',
  stateMutability: 'view',
  inputs: [{ name: 'account', type: 'address' }],
  outputs: [{ name: '', type: 'uint256' }],
}];

function ensureConfigDir() {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
}

function deriveKey(passphrase, salt) {
  // OpenSSL's scrypt needs ~128 * N * r bytes plus working overhead. With our
  // params (N=32768, r=8) that's 32MiB + slack; we give it 64MiB to be safe.
  return scryptSync(Buffer.from(passphrase, 'utf8'), salt, KEY_LEN, {
    N: KDF_N, r: KDF_R, p: KDF_P, maxmem: 64 * 1024 * 1024,
  });
}

/**
 * Encrypt a hex private key with a user passphrase. Returns the keystore JSON
 * envelope. Format:
 *   {
 *     format: 'shumi-keystore-v1',
 *     address: '0x...',         // public address for quick lookup without decrypt
 *     kdf: { n, r, p, salt },   // scrypt parameters + salt
 *     cipher: { iv, ciphertext, authTag }, // AES-256-GCM
 *     createdAt: ISO string
 *   }
 */
function encryptKeystore(privateKey, passphrase, address) {
  const salt = randomBytes(SALT_LEN);
  const key = deriveKey(passphrase, salt);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(privateKey.replace(/^0x/, ''), 'hex');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    format: KEYSTORE_FORMAT,
    address,
    kdf: {
      n: KDF_N, r: KDF_R, p: KDF_P,
      salt: salt.toString('hex'),
    },
    cipher: {
      iv: iv.toString('hex'),
      ciphertext: ciphertext.toString('hex'),
      authTag: authTag.toString('hex'),
    },
    createdAt: new Date().toISOString(),
  };
}

export const WRONG_PASSPHRASE_MESSAGE = 'Invalid passphrase or corrupted keystore.';

function decryptKeystore(keystore, passphrase) {
  if (keystore.format !== KEYSTORE_FORMAT) {
    throw new Error(`Unknown keystore format: ${keystore.format}. Expected ${KEYSTORE_FORMAT}.`);
  }
  const salt = Buffer.from(keystore.kdf.salt, 'hex');
  const key = deriveKey(passphrase, salt);
  const iv = Buffer.from(keystore.cipher.iv, 'hex');
  const ciphertext = Buffer.from(keystore.cipher.ciphertext, 'hex');
  const authTag = Buffer.from(keystore.cipher.authTag, 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  let plaintext;
  try {
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (err) {
    throw new Error(WRONG_PASSPHRASE_MESSAGE);
  }
  return '0x' + plaintext.toString('hex');
}

export function hasKeystore() {
  return existsSync(KEYSTORE_PATH);
}

export function hasEnvKey() {
  const k = process.env.SHUMI_X402_PRIVATE_KEY;
  return typeof k === 'string' && k.length > 0;
}

/**
 * Returns true if any signing mechanism is configured. Used for early UX:
 *   if (!hasWallet()) → "No wallet. Run `shumi wallet create` or set SHUMI_X402_PRIVATE_KEY"
 */
export function hasWallet() {
  return hasEnvKey() || hasKeystore();
}

/**
 * Generate a fresh wallet, encrypt with passphrase, write to disk (0600).
 * Returns the address. Throws if a keystore already exists.
 */
export function createKeystore(passphrase) {
  if (hasKeystore()) {
    throw new Error(`A wallet already exists at ${KEYSTORE_PATH}. Delete it first if you really want a new one.`);
  }
  if (!passphrase || passphrase.length < 8) {
    throw new Error('Passphrase must be at least 8 characters.');
  }
  ensureConfigDir();

  // Generate a fresh secp256k1 private key
  const pkBytes = randomBytes(32);
  const privateKey = '0x' + pkBytes.toString('hex');
  const account = privateKeyToAccount(privateKey);

  const keystore = encryptKeystore(privateKey, passphrase, account.address);
  writeFileSync(KEYSTORE_PATH, JSON.stringify(keystore, null, 2), { mode: 0o600 });
  chmodSync(KEYSTORE_PATH, 0o600);

  return account.address;
}

/**
 * Read the keystore's address WITHOUT decrypting. Available even when locked.
 * Used by `shumi wallet address` and the paywall confirmation prompt header.
 */
export function readKeystoreAddress() {
  if (hasEnvKey()) {
    const account = privateKeyToAccount(process.env.SHUMI_X402_PRIVATE_KEY);
    return account.address;
  }
  if (!hasKeystore()) return null;
  const keystore = JSON.parse(readFileSync(KEYSTORE_PATH, 'utf8'));
  return keystore.address;
}

/**
 * Load private key from env var (fast path) OR decrypt keystore with passphrase.
 * The passphrase callback is only invoked when keystore decryption is required —
 * env-var path skips it entirely.
 */
export function loadPrivateKey({ passphrase = null } = {}) {
  if (hasEnvKey()) {
    const k = process.env.SHUMI_X402_PRIVATE_KEY;
    if (!k.startsWith('0x') || k.length !== 66) {
      throw new Error('SHUMI_X402_PRIVATE_KEY must be 32 bytes (0x + 64 hex chars).');
    }
    return k;
  }
  if (!hasKeystore()) {
    throw new Error('No wallet configured. Run `shumi wallet create` or set SHUMI_X402_PRIVATE_KEY.');
  }
  if (!passphrase) {
    throw new Error('Wallet is locked. Passphrase required to sign.');
  }
  const keystore = JSON.parse(readFileSync(KEYSTORE_PATH, 'utf8'));
  return decryptKeystore(keystore, passphrase);
}

/**
 * Build a viem walletClient on Base mainnet. Used by x402-fetch's
 * `wrapFetchWithPayment` — the signing happens through viem's typed-data
 * machinery against the standard EIP-3009 USDC domain.
 *
 * Most callers want createX402Signer below; this is the lower-level escape
 * hatch if anyone needs the raw viem client.
 */
export function buildWalletClient(privateKey) {
  const account = privateKeyToAccount(privateKey);
  return createWalletClient({
    account,
    chain: base,
    transport: http(process.env.SHUMI_BASE_RPC_URL || 'https://mainnet.base.org'),
  });
}

/**
 * Spend limits the package enforces when it signs: only KNOWN_ASSETS, and never
 * more than the amount x402-client.js checked against the user's price ceiling
 * and daily cap. That replaces the package's own $1 limit, which would block
 * someone who raised their ceiling.
 */
function spendControls(approvedUnits) {
  const maxAmountPerPayment = String(approvedUnits);
  return {
    maxAmountPerPayment: false,
    allowedAssets: Object.entries(KNOWN_ASSETS).flatMap(([chainId, assets]) =>
      Object.keys(assets).flatMap((asset) =>
        // The v1 row names its chain `base`, so it needs an entry of its own.
        [`eip155:${chainId}`, ...(Number(chainId) === base.id ? ['base'] : [])]
          .map((network) => ({ network, asset, maxAmountPerPayment })))),
  };
}

/**
 * Build the x402 payment client for a private key. It signs at most
 * `approvedUnits` (the token's base units); without that it refuses to sign.
 *
 * Two registrations, because our server speaks both dialects at once and a
 * client that handles only one silently cannot pay on the other:
 *
 *   - `eip155:*` (v2) — CAIP-2 rows, any EVM chain. This is what makes paying
 *     on a chain nobody hard-coded possible at all.
 *   - `base` (v1)     — the legacy row our own API still emits as `network:
 *     "base"`, kept because v1 clients in the wild only understand that
 *     spelling and we are not going to break them to tidy this up.
 *
 * Replaces `createSigner('base', …)` from `x402-fetch@1.2.0`, whose network
 * argument was validated against a closed 17-entry enum — it could not express
 * `eip155:4663` at all, and the whole v1 line has been frozen since April 2026.
 */
export function createPaymentClient(privateKey, approvedUnits) {
  const account = privateKeyToAccount(privateKey);
  return new x402Client()
    .setSpendControls(spendControls(approvedUnits))
    .register('eip155:*', new ExactEvmScheme(account))
    .registerV1('base', new ExactEvmSchemeV1(account));
}

/**
 * Kept for callers that only need an address-bearing signer. The payment path
 * uses createPaymentClient above.
 */
export async function createX402Signer(privateKey) {
  return privateKeyToAccount(privateKey);
}

const publicClient = createPublicClient({
  chain: base,
  transport: http(process.env.SHUMI_BASE_RPC_URL || 'https://mainnet.base.org'),
});

/**
 * Read USDC balance for an address on Base. Returns the human-readable string
 * (e.g. "4.83") and the raw BigInt for downstream comparisons.
 *
 * Base-specific by design — `shumi wallet balance` reports the funding wallet,
 * and Base is where funding happens. Payments on other chains read their
 * balance through balanceOnChain below.
 */
export async function getUsdcBalance(address) {
  const raw = await publicClient.readContract({
    address: USDC_ADDRESS_BASE,
    abi: ERC20_BALANCE_ABI,
    functionName: 'balanceOf',
    args: [address],
  });
  return {
    formatted: formatUnits(raw, USDC_DECIMALS),
    raw,
  };
}

/**
 * Balance + token metadata for whichever chain a challenge asked us to pay on.
 *
 * Decimals are read from the token rather than assumed: the 402 gives an amount
 * in base units and never says how many decimals they are. Assuming 6 renders a
 * wrong number in the one prompt where a wrong number costs money.
 *
 * Returns null when the challenge names a chain this CLI has no RPC for —
 * the caller must decline rather than pay somewhere it cannot see.
 */
export async function balanceOnChain(network, asset, address) {
  const chain = chainForNetwork(network);
  if (!chain) return null;
  const meta = await getTokenMeta(chain, asset);
  const raw = await getTokenBalance(chain, asset, address);
  return {
    chain,
    symbol: meta.symbol,
    decimals: meta.decimals,
    raw,
    formatted: formatUnits(raw, meta.decimals),
    rpcUrl: rpcUrlFor(chain),
  };
}

/**
 * Build a Coinbase Onramp deep link pre-filled for USDC-on-Base, targeting
 * the user's wallet. Free product; no API key needed for the URL itself.
 *
 * Sticky: Coinbase has changed this URL shape twice in the last 12 months.
 * If they change it again, update the constants here.
 */
export function buildOnrampUrl(destinationAddress, presetUsdAmount = 25) {
  const url = new URL('https://pay.coinbase.com/buy/select-asset');
  url.searchParams.set(
    'destinationWallets',
    JSON.stringify([{ address: destinationAddress, blockchains: ['base'], assets: ['USDC'] }])
  );
  url.searchParams.set('defaultAsset', 'USDC');
  url.searchParams.set('defaultNetwork', 'base');
  if (presetUsdAmount > 0) url.searchParams.set('presetCryptoAmount', String(presetUsdAmount));
  return url.toString();
}

/**
 * Append a payment receipt to ~/.shumi/payments.log (JSON-per-line). One row
 * per successful x402 settlement. Users can grep this offline for cost
 * reconciliation. Failures are silent: the daily cap counts spend.log, not this.
 */
export function appendPaymentReceipt(fields) {
  try {
    ensureConfigDir();
    const line = JSON.stringify({ ts: new Date().toISOString(), ...fields }) + '\n';
    writeFileSync(PAYMENTS_LOG_PATH, line, { flag: 'a', mode: 0o600 });
  } catch {
    // Receipt logging is best-effort; never break the request flow.
  }
}

// Money below is counted in whole micro-dollars, so sums are exact.
const micros = (usd) => Math.round((parseFloat(usd) || 0) * 1e6);

function readJsonLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((l) => {
    // Tolerate malformed lines — old CLI versions, manual edits, etc.
    try { const r = JSON.parse(l); return r && typeof r === 'object' ? [r] : []; } catch { return []; }
  });
}

/**
 * Today's spend in micro-dollars. Two sources: spend.log has a row for every
 * payment sent, written before the signature leaves this machine. payments.log
 * adds only receipts with no such row, which older CLI versions wrote.
 *
 * With `uptoId`, spend.log is counted only up to and including that row.
 * Returns null when that row is not there.
 */
function spentTodayMicros(uptoId) {
  const today = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'
  const isToday = (r) => typeof r.ts === 'string' && r.ts.slice(0, 10) === today;
  const spends = readJsonLines(SPEND_LOG_PATH);
  const released = new Set(spends.filter((r) => r.released).map((r) => r.id));
  const logged = new Set(spends.map((r) => r.id));

  let counted = spends;
  if (uptoId) {
    const own = spends.findIndex((r) => r.id === uptoId);
    if (own < 0) return null;
    counted = spends.slice(0, own + 1);
  }
  const rows = [
    ...counted.filter((r) => !r.released && !released.has(r.id)),
    ...readJsonLines(PAYMENTS_LOG_PATH).filter((r) => !r.spendId || !logged.has(r.spendId)),
  ];
  return rows.filter(isToday).reduce((sum, r) => sum + micros(r.amountUsdc), 0);
}

// Spend that could not be written to disk; it still counts within this process.
let unloggedMicros = 0;

/**
 * Today's spend in USDC dollars, since UTC midnight. Simpler than a rolling 24h
 * ("today's spend"), and it matches the `ts` ISO strings we write.
 *
 * On a read error only this process's own spend counts (fail-open — we'd rather
 * let a paying user through than block them because the log got corrupted).
 */
export function sumSpendSinceUtcMidnight() {
  let logged = 0;
  try { logged = spentTodayMicros(); } catch { /* fail-open */ }
  return (logged + unloggedMicros) / 1e6;
}

function appendSpendRow(row) {
  ensureConfigDir();
  // The leading newline keeps this row readable after a half-written one.
  writeFileSync(SPEND_LOG_PATH, '\n' + JSON.stringify(row) + '\n', { flag: 'a', mode: 0o600 });
}

/**
 * Count a payment toward the daily cap before it is signed. Returns
 * { ok, id, spentUsdc }; when `ok` is false nothing was counted.
 *
 * Write first, then check. Appends land in one order that every process sees,
 * and each payment counts only the rows ahead of its own, so parallel requests
 * cannot both take the last of the allowance, in one process or in many.
 */
export function reserveSpend(amountUsdc, capUsdc) {
  const amount = micros(amountUsdc);
  const cap = micros(capUsdc);
  const id = randomBytes(12).toString('hex');
  let total = null;
  try {
    appendSpendRow({ id, ts: new Date().toISOString(), amountUsdc });
    total = spentTodayMicros(id);
  } catch { /* total stays null */ }

  if (total === null) {
    // No usable log, for example a read-only home directory.
    const spent = micros(sumSpendSinceUtcMidnight());
    if (spent + amount > cap) return { ok: false, id: null, spentUsdc: spent / 1e6 };
    unloggedMicros += amount;
    return { ok: true, id: null, spentUsdc: spent / 1e6 };
  }
  total += unloggedMicros;
  const ok = total <= cap;
  if (!ok) releaseSpend(id);
  return { ok, id: ok ? id : null, spentUsdc: (total - amount) / 1e6 };
}

/** Take back a reserved payment. Only for one whose signature was never sent. */
export function releaseSpend(id) {
  if (!id) return;
  try { appendSpendRow({ id, released: true }); } catch { /* stays counted */ }
}

// Exported for tests
export const __testing = {
  encryptKeystore,
  decryptKeystore,
  KEYSTORE_PATH,
};
