/**
 * Offline signing with Safe for ETH, USDT and USDC (watch-only keys).
 *
 * MyCoins writes the unsigned EIP-1559 TX; Safe reads everything it shows from those
 * bytes, signs their keccak256 and returns the signed TX (Safe repo, EthTx.java):
 *   request: {"ver":"2","chain":"ETH","sender":"0x…","unsignedTx":"02f8…"}
 *   reply:   0x02 || rlp([...the 9 unsigned fields, yParity, r, s]) as hex
 * Before broadcasting, MyCoins checks the reply is exactly the TX it asked for, signed by
 * the sender's key.
 */

import * as secp from '@noble/secp256k1';
import {CoinType} from '../types';
import {keccak256} from '../../crypto/hash';
import {bytesToHex, hexToBytes} from '../../crypto/encoding';
import {buildUnsignedPayload} from './tx-builder';
import {encodeTransferData, ERC20_CONTRACTS} from '../erc20/tx-builder';
import {encodeRLP, RLPInput} from './rlp';

export const ETH_GAS_LIMIT = 21000n;
export const TOKEN_GAS_LIMIT = 65000n;
/** Safe's EthTx.MAX_FEE_WEI: it won't sign a TX whose gas can cost more than 0.05 ETH. */
export const SAFE_MAX_ETH_FEE_WEI = 50_000_000_000_000_000n;

export interface SafeEthRequest {
  ver: '2';
  chain: 'ETH';
  sender: string;
  unsignedTx: string;
}

/** True for a 0x address: all lower case, all upper case, or a correct EIP-55 checksum. */
export function isEthAddress(address: string): boolean {
  const a = address.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return false;
  const body = a.slice(2);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return true;
  return toChecksumAddress(a) === a;
}

/** EIP-55: a hex letter is upper case where the keccak256 of the lower-case address has a nibble ≥ 8. */
export function toChecksumAddress(address: string): string {
  const lower = address.trim().slice(2).toLowerCase();
  const hash = bytesToHex(keccak256(new TextEncoder().encode(lower)));
  let out = '0x';
  for (let i = 0; i < 40; i++) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

/**
 * The unsigned TX Safe signs: an ETH transfer, or a USDT/USDC `transfer` to the token
 * contract. `maxFee` is the most its gas can cost (gasLimit × maxFeePerGas), in wei.
 */
export function buildSafeEthRequest(params: {
  coin: CoinType;
  fromAddress: string;
  toAddress: string;
  amount: bigint; // wei, or the token's smallest unit
  nonce: number;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}): {request: SafeEthRequest; json: string; maxFee: bigint} {
  const {coin, fromAddress, toAddress, amount, nonce, maxFeePerGas, maxPriorityFeePerGas} = params;
  if (coin !== CoinType.ETH && coin !== CoinType.USDT && coin !== CoinType.USDC) {
    throw new Error(`Not an Ethereum coin: ${coin}`);
  }
  if (!isEthAddress(fromAddress)) throw new Error('Bad sender address');
  if (!isEthAddress(toAddress)) throw new Error('Bad recipient address');
  if (/^0x0{40}$/i.test(toAddress.trim())) throw new Error('Bad recipient address');
  if (amount <= 0n) throw new Error('Amount must be above 0');
  if (maxFeePerGas <= 0n || maxPriorityFeePerGas > maxFeePerGas) throw new Error('Bad gas price');

  const token = coin !== CoinType.ETH;
  const gasLimit = token ? TOKEN_GAS_LIMIT : ETH_GAS_LIMIT;
  const maxFee = gasLimit * maxFeePerGas;
  if (maxFee > SAFE_MAX_ETH_FEE_WEI) throw new Error('Gas is too expensive now: Safe signs at most 0.05 ETH of gas');
  const contract = token ? (coin === CoinType.USDT ? ERC20_CONTRACTS.USDT : ERC20_CONTRACTS.USDC) : '';
  const payload = buildUnsignedPayload({
    chainId: 1,
    nonce,
    maxPriorityFeePerGas,
    maxFeePerGas,
    gasLimit,
    to: token ? contract : toAddress.trim(),
    value: token ? 0n : amount,
    data: token ? encodeTransferData(toAddress.trim(), amount) : new Uint8Array(0),
  });
  const request: SafeEthRequest = {
    ver: '2',
    chain: 'ETH',
    sender: toChecksumAddress(fromAddress),
    unsignedTx: bytesToHex(payload),
  };
  return {request, json: JSON.stringify(request), maxFee};
}

// --- Signed TX ---

type Rlp = Uint8Array | Rlp[];

/** Strict RLP decode of one item that uses all of `bytes`. */
export function decodeRlp(bytes: Uint8Array): Rlp {
  let p = 0;
  const read = (end: number): Rlp => {
    if (p >= end) throw new Error('RLP item is incomplete');
    const b = bytes[p];
    if (b < 0x80) return bytes.slice(p, ++p);
    const list = b >= 0xc0;
    const base = list ? 0xc0 : 0x80;
    p++;
    let len = b - base;
    if (len >= 56) {
      const n = len - 55;
      if (n > 4 || p + n > end || bytes[p] === 0) throw new Error('Bad RLP length');
      len = 0;
      for (let i = 0; i < n; i++) len = len * 256 + bytes[p++];
      if (len < 56) throw new Error('Bad RLP length');
    }
    if (p + len > end) throw new Error('RLP item is incomplete');
    const itemEnd = p + len;
    if (!list) {
      const s = bytes.slice(p, itemEnd);
      if (len === 1 && s[0] < 0x80) throw new Error('RLP byte is not minimal');
      p = itemEnd;
      return s;
    }
    const items: Rlp[] = [];
    while (p < itemEnd) items.push(read(itemEnd));
    return items;
  };
  const item = read(bytes.length);
  if (p !== bytes.length) throw new Error('Extra bytes after the RLP item');
  return item;
}

function toBigInt(b: Uint8Array): bigint {
  return b.length === 0 ? 0n : BigInt('0x' + bytesToHex(b));
}

/** The fields of a signed type-2 TX; throws unless `hex` is exactly one. */
export function parseSignedEthTx(hex: string): {fields: Rlp[]; unsigned: Uint8Array; yParity: number; r: bigint; s: bigint} {
  const clean = hex.trim().replace(/^0x/i, '');
  const bytes = hexToBytes(clean);
  if (bytes.length < 2 || bytes[0] !== 0x02) throw new Error('Not an EIP-1559 TX');
  const item = decodeRlp(bytes.slice(1));
  if (!Array.isArray(item) || item.length !== 12) throw new Error('A signed EIP-1559 TX has 12 fields');
  for (const i of [9, 10, 11]) if (Array.isArray(item[i])) throw new Error('Bad signature field');
  const rlp = encodeRLP(item.slice(0, 9) as RLPInput[]);
  const unsigned = new Uint8Array(1 + rlp.length);
  unsigned[0] = 0x02;
  unsigned.set(rlp, 1);
  return {
    fields: item,
    unsigned,
    yParity: Number(toBigInt(item[9] as Uint8Array)),
    r: toBigInt(item[10] as Uint8Array),
    s: toBigInt(item[11] as Uint8Array),
  };
}

/** True once the joined text is one whole signed type-2 TX. */
export function isWholeSignedEthTx(hex: string): boolean {
  try {
    parseSignedEthTx(hex);
    return true;
  } catch {
    return false;
  }
}

/** The address that signed a type-2 TX (EIP-55), recovered from its signature. */
export function ethSigner(hex: string): string {
  const {unsigned, yParity, r, s} = parseSignedEthTx(hex);
  if (yParity !== 0 && yParity !== 1) throw new Error('Bad signature');
  const sig = new Uint8Array(65);
  sig[0] = yParity;
  sig.set(hexToBytes(r.toString(16).padStart(64, '0')), 1);
  sig.set(hexToBytes(s.toString(16).padStart(64, '0')), 33);
  const pub = secp.recoverPublicKey(sig, keccak256(unsigned), {prehash: false});
  const full = secp.Point.fromBytes(pub).toBytes(false);
  return toChecksumAddress('0x' + bytesToHex(keccak256(full.slice(1)).slice(12)));
}

/**
 * Checks Safe's signed TX before it is broadcast: exactly the unsigned TX of the request,
 * signed by the sender. Returns its hash.
 */
export function checkSignedEthTx(hex: string, request: SafeEthRequest): {txHash: string} {
  const {unsigned} = parseSignedEthTx(hex);
  if (bytesToHex(unsigned) !== request.unsignedTx.toLowerCase().replace(/^0x/, '')) {
    throw new Error('Signed TX is not the one asked for');
  }
  if (ethSigner(hex).toLowerCase() !== request.sender.toLowerCase()) {
    throw new Error("Signed TX isn't signed by the sender's key");
  }
  const bytes = hexToBytes(hex.trim().replace(/^0x/i, ''));
  return {txHash: '0x' + bytesToHex(keccak256(bytes))};
}
