/**
 * BIP39 mnemonic phrases and BIP32 derivation, for porting keys out of
 * another wallet's phrase (Add Key → Mnemonic). MyCoins reads a phrase once
 * to do that; it never makes or keeps one.
 *
 * The same scheme as Freer and Safe (Android `KeyTools`, Swift
 * `Bip39`/`Bip32`); `__tests__/crypto/bip39.test.ts` pins the published
 * vectors they all pin. This file is identical in MyCoins for Android, iOS
 * and macOS.
 */
import {hmac} from '@noble/hashes/hmac.js';
import {pbkdf2Async} from '@noble/hashes/pbkdf2.js';
import {sha256, sha512} from '@noble/hashes/sha2.js';
import {keccak_256} from '@noble/hashes/sha3.js';
import * as secp from '@noble/secp256k1';
import {BIP39_ENGLISH} from './bip39-words';

export type Bip39FailureKind =
  | 'empty'
  | 'wordCount'
  | 'unknownWord'
  | 'checksum';

export class Bip39Error extends Error {
  constructor(public kind: Bip39FailureKind, public detail: string = '') {
    super(`BIP39 ${kind}${detail ? `: ${detail}` : ''}`);
  }
}

const WORD_INDEX: Map<string, number> = new Map(
  BIP39_ENGLISH.map((w, i) => [w, i]),
);

const utf8 = (s: string) => new TextEncoder().encode(s);
const nfkd = (s: string) =>
  typeof s.normalize === 'function' ? s.normalize('NFKD') : s;

/** NFKD, lower case, words joined by single spaces: the form BIP39 hashes. */
export function normalizeMnemonic(mnemonic: string): string {
  return nfkd(mnemonic).toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

/**
 * The entropy a phrase encodes. Throws a {@link Bip39Error} for, in this
 * order, a word not in the list, the word count, then the checksum.
 */
export function mnemonicToEntropy(mnemonic: string): Uint8Array {
  const words = normalizeMnemonic(mnemonic).split(' ').filter(Boolean);
  if (words.length === 0) {
    throw new Bip39Error('empty');
  }
  const indices = words.map(w => {
    const i = WORD_INDEX.get(w);
    if (i === undefined) {
      throw new Bip39Error('unknownWord', w);
    }
    return i;
  });
  if (words.length < 12 || words.length > 24 || words.length % 3 !== 0) {
    throw new Bip39Error('wordCount', String(words.length));
  }
  const bits: number[] = [];
  for (const i of indices) {
    for (let b = 10; b >= 0; b--) {
      bits.push((i >> b) & 1);
    }
  }
  // Every 3 words carry 32 bits of entropy and 1 bit of checksum.
  const checksumBits = words.length / 3;
  const entropyBits = bits.length - checksumBits;
  const entropy = new Uint8Array(entropyBits / 8);
  for (let i = 0; i < entropy.length; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) {
      v = (v << 1) | bits[i * 8 + b];
    }
    entropy[i] = v;
  }
  const hash = sha256(entropy);
  for (let i = 0; i < checksumBits; i++) {
    if (bits[entropyBits + i] !== ((hash[i >> 3] >> (7 - (i % 8))) & 1)) {
      throw new Bip39Error('checksum');
    }
  }
  return entropy;
}

/** The phrase for 16, 20, 24, 28 or 32 bytes of entropy. */
export function entropyToMnemonic(entropy: Uint8Array): string {
  if (entropy.length < 16 || entropy.length > 32 || entropy.length % 4 !== 0) {
    throw new Error(
      `Entropy must be 16-32 bytes in steps of 4, got ${entropy.length}`,
    );
  }
  const hash = sha256(entropy);
  const bits: number[] = [];
  entropy.forEach(byte => {
    for (let b = 7; b >= 0; b--) {
      bits.push((byte >> b) & 1);
    }
  });
  for (let i = 0; i < entropy.length / 4; i++) {
    bits.push((hash[i >> 3] >> (7 - (i % 8))) & 1);
  }
  const words: string[] = [];
  for (let w = 0; w < bits.length / 11; w++) {
    let index = 0;
    for (let b = 0; b < 11; b++) {
      index = (index << 1) | bits[w * 11 + b];
    }
    words.push(BIP39_ENGLISH[index]);
  }
  return words.join(' ');
}

/**
 * The 64-byte seed: PBKDF2-HMAC-SHA512, 2048 rounds, salt "mnemonic" +
 * passphrase. Asynchronous so the screen keeps drawing on a slow phone.
 * Check the phrase with {@link mnemonicToEntropy} first.
 */
export function mnemonicToSeed(
  mnemonic: string,
  passphrase: string = '',
): Promise<Uint8Array> {
  const password = utf8(normalizeMnemonic(mnemonic));
  if (password.length === 0) {
    throw new Bip39Error('empty');
  }
  return pbkdf2Async(sha512, password, utf8(nfkd('mnemonic' + passphrase)), {
    c: 2048,
    dkLen: 64,
  });
}

// ---- BIP32 ----

export const HARDENED = 0x80000000;
const N = BigInt(
  '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141',
);

const toBig = (b: Uint8Array) =>
  BigInt(
    '0x' +
      (Array.from(b, x => x.toString(16).padStart(2, '0')).join('') || '0'),
  );
function to32(n: bigint): Uint8Array {
  const hex = n.toString(16).padStart(64, '0');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** The 32-byte private key at `path` under a BIP39 seed. */
export function bip32PrivateKey(seed: Uint8Array, path: number[]): Uint8Array {
  let I = hmac(sha512, utf8('Bitcoin seed'), seed);
  let key: Uint8Array = I.slice(0, 32);
  let chain = I.slice(32);
  const master = toBig(key);
  if (master === 0n || master >= N) {
    throw new Error('Invalid BIP32 master key');
  }
  for (const index of path) {
    const data = new Uint8Array(37);
    if (index >= HARDENED) {
      data.set(key, 1);
    } else {
      data.set(secp.getPublicKey(key, true), 0);
    }
    data[33] = (index >>> 24) & 0xff;
    data[34] = (index >>> 16) & 0xff;
    data[35] = (index >>> 8) & 0xff;
    data[36] = index & 0xff;
    I = hmac(sha512, chain, data);
    const tweak = toBig(I.slice(0, 32));
    if (tweak >= N) {
      throw new Error('Invalid BIP32 child key; use the next index');
    }
    const child = (tweak + toBig(key)) % N;
    if (child === 0n) {
      throw new Error('Invalid BIP32 child key; use the next index');
    }
    key.fill(0);
    key = to32(child);
    chain = I.slice(32);
  }
  return key;
}

const plainPath = (text: string) =>
  text.replace(/\s/g, '').replace(/[’′]/g, "'");

/** Parses `m/44'/0'/0'/0/5`; h, H and the curly ’ ′ a phone types also mark hardened. */
export function parseBip32Path(text: string): number[] {
  const path = plainPath(text);
  if (path === 'm' || path === 'M') {
    return [];
  }
  if (!/^[mM]\//.test(path)) {
    throw new Error('Path must start with m/');
  }
  return path
    .slice(2)
    .split('/')
    .map(level => {
      const hardened = /['hH]$/.test(level);
      const digits = hardened ? level.slice(0, -1) : level;
      if (!/^\d{1,10}$/.test(digits) || Number(digits) >= HARDENED) {
        throw new Error(`Bad path level: ${level}`);
      }
      return hardened ? Number(digits) + HARDENED : Number(digits);
    });
}

export function formatBip32Path(path: number[]): string {
  return [
    'm',
    ...path.map(i => (i >= HARDENED ? `${i - HARDENED}'` : `${i}`)),
  ].join('/');
}

/** The template's `i` level becomes `index`; without one, the index is appended. */
export function bip32PathFor(template: string, index: number): number[] {
  const text = plainPath(template);
  const levels = text.split('/');
  let found = false;
  for (let n = 1; n < levels.length; n++) {
    if (['i', "i'", 'ih', 'iH'].includes(levels[n])) {
      if (found) {
        throw new Error('Only one i level');
      }
      levels[n] = index + levels[n].slice(1);
      found = true;
    }
  }
  return parseBip32Path(found ? levels.join('/') : `${text}/${index}`);
}

/** EIP-55 mixed-case checksum form of an Ethereum address, as wallets show it. */
export function toEip55(address: string): string {
  const hex = address.replace(/^0x/i, '').toLowerCase();
  const hash = keccak_256(utf8(hex));
  let out = '0x';
  for (let i = 0; i < hex.length; i++) {
    const nibble = (hash[i >> 1] >> (i % 2 === 0 ? 4 : 0)) & 0x0f;
    out += nibble >= 8 ? hex[i].toUpperCase() : hex[i];
  }
  return out;
}
