/**
 * The output script that pays an address, per coin, checked strictly: the address
 * must be of that coin and of a type we can pay. Anything else throws, so a send
 * can never pay a script nobody can spend (e.g. a P2SH `3…` address read as a key hash).
 */
import {CoinType} from './types';
import {fromBase58Check, decodeCashAddr} from '../crypto/encoding';

export function p2pkhScript(hash: Uint8Array): Uint8Array {
  // OP_DUP OP_HASH160 <20> OP_EQUALVERIFY OP_CHECKSIG
  const s = new Uint8Array(25);
  s.set([0x76, 0xa9, 0x14]);
  s.set(hash, 3);
  s[23] = 0x88;
  s[24] = 0xac;
  return s;
}

export function p2shScript(hash: Uint8Array): Uint8Array {
  // OP_HASH160 <20> OP_EQUAL
  const s = new Uint8Array(23);
  s.set([0xa9, 0x14]);
  s.set(hash, 2);
  s[22] = 0x87;
  return s;
}

/** OP_version <program>: P2WPKH / P2WSH (v0), P2TR (v1). */
export function witnessScript(version: number, program: Uint8Array): Uint8Array {
  const s = new Uint8Array(2 + program.length);
  s[0] = version === 0 ? 0x00 : 0x50 + version;
  s[1] = program.length;
  s.set(program, 2);
  return s;
}

// --- Bech32 / Bech32m (BIP173, BIP350) ---

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(data: number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from !== 0) return null;
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) {
    return null;
  }
  return out;
}

/** Decodes a SegWit address for `hrp` ('bc'); null unless it is valid per BIP173/BIP350. */
export function decodeSegwitAddress(
  hrp: string,
  address: string,
): {version: number; program: Uint8Array} | null {
  if (address.length < 14 || address.length > 90) return null;
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) return null;
  const addr = address.toLowerCase();
  const pos = addr.lastIndexOf('1');
  if (pos < 1 || pos + 7 > addr.length) return null;
  if (addr.slice(0, pos) !== hrp) return null;
  const data: number[] = [];
  for (const c of addr.slice(pos + 1)) {
    const d = CHARSET.indexOf(c);
    if (d === -1) return null;
    data.push(d);
  }
  const check = polymod([...hrpExpand(hrp), ...data]);
  const version = data[0];
  if (version > 16) return null;
  // v0 uses Bech32, v1+ Bech32m: the wrong one is refused.
  if (check !== (version === 0 ? BECH32_CONST : BECH32M_CONST)) return null;
  const prog = convertBits(data.slice(1, -6), 5, 8, false);
  if (!prog || prog.length < 2 || prog.length > 40) return null;
  if (version === 0 && prog.length !== 20 && prog.length !== 32) return null;
  return {version, program: Uint8Array.from(prog)};
}

/** Encodes a SegWit address (v0 Bech32, v1+ Bech32m). */
export function encodeSegwitAddress(hrp: string, version: number, program: Uint8Array): string {
  const data = [version, ...(convertBits(Array.from(program), 8, 5, true) as number[])];
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ (version === 0 ? BECH32_CONST : BECH32M_CONST);
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) checksum.push((mod >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...checksum].map(d => CHARSET[d]).join('');
}

// --- Per coin ---

const BASE58_VERSIONS: Partial<Record<CoinType, {p2pkh: number; p2sh: number}>> = {
  [CoinType.BTC]: {p2pkh: 0x00, p2sh: 0x05},
  [CoinType.DOGE]: {p2pkh: 0x1e, p2sh: 0x16},
  [CoinType.FCH]: {p2pkh: 0x23, p2sh: 0x05},
};

function base58Script(coin: CoinType, address: string): Uint8Array {
  const versions = BASE58_VERSIONS[coin]!;
  let decoded;
  try {
    decoded = fromBase58Check(address);
  } catch {
    throw new Error(`Not a valid ${coin} address`);
  }
  const {version, hash} = decoded;
  if (hash.length !== 20) throw new Error(`Not a valid ${coin} address`);
  if (version === versions.p2pkh) return p2pkhScript(hash);
  if (version === versions.p2sh) return p2shScript(hash);
  throw new Error(`Not a ${coin} address`);
}

/** The output script paying `address` on `coin`. Throws unless the address is valid for that coin. */
export function addressToScript(coin: CoinType, address: string): Uint8Array {
  const a = address.trim();
  switch (coin) {
    case CoinType.BTC: {
      if (/^bc1/i.test(a)) {
        const w = decodeSegwitAddress('bc', a);
        if (!w) throw new Error('Not a valid BTC address');
        // SegWit v0 only: P2WPKH (bc1q…, 20 bytes) and P2WSH (bc1q…, 32 bytes).
        // Taproot (bc1p…) and later versions are not supported.
        if (w.version === 0) return witnessScript(0, w.program);
        if (w.version === 1) throw new Error('Taproot (bc1p…) addresses are not supported');
        throw new Error('Unsupported BTC address type');
      }
      return base58Script(coin, a);
    }
    case CoinType.DOGE:
    case CoinType.FCH:
      return base58Script(coin, a);
    case CoinType.BCH: {
      let d;
      try {
        d = decodeCashAddr(a);
      } catch {
        throw new Error('Not a valid BCH CashAddr address');
      }
      if (d.prefix !== 'bitcoincash' || d.hash.length !== 20) throw new Error('Not a BCH CashAddr address');
      if (d.type === 0) return p2pkhScript(d.hash);
      if (d.type === 1) return p2shScript(d.hash);
      throw new Error('Unsupported CashAddr type');
    }
    default:
      throw new Error(`${coin} has no UTXO addresses`);
  }
}

/** For the send screen: null if `address` can be paid on `coin`, else why not. */
export function addressProblem(coin: CoinType, address: string): string | null {
  try {
    addressToScript(coin, address);
    return null;
  } catch (e: any) {
    return e.message;
  }
}
