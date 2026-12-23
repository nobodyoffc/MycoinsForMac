/**
 * Offline signing with Safe for watch-only keys.
 *
 * MyCoins holds only the public key. It picks the coins, writes an unsigned
 * request in Safe's RawTxInfo format, and shows it as QR. Safe signs it offline
 * and shows the signed TX as QR. MyCoins reads it back, checks it spends exactly
 * the coins it asked for and pays exactly whom it asked to, then broadcasts.
 *
 * Safe's format (Safe repo, MULTICHAIN_SIGNING_PLAN.md):
 *   {"ver":"2","chain":"BCH","sender":…,"inputs":[{birthTxId,birthIndex,value,owner}],
 *    "outputs":[{owner,value}],"changeTo":…,"feeRate":<coin per KB>}
 * `outputs` are the recipients only; Safe works out the fee from feeRate and
 * adds the change output itself.
 */

import {addressToScript} from './address-script';
import {CoinType} from './types';
import {TxInput, selectUTXOs} from './utxo-common';
import {
  bytesToHex,
  hexToBytes,
  toBase58Check,
} from '../crypto/encoding';
import {doubleSha256} from '../crypto/hash';

/**
 * Coins Safe can sign today. BTC from the key's bc1q… (P2WPKH) and classic 1… addresses;
 * a classic input goes with its previous TX (`prevTxs`), as its signature doesn't commit
 * to the amount, and so does every DOGE input. ETH, USDT and USDC go as an unsigned
 * EIP-1559 TX (eth/offline-eth.ts).
 */
export const SAFE_SIGNABLE: CoinType[] = [
  CoinType.FCH,
  CoinType.BCH,
  CoinType.BTC,
  CoinType.DOGE,
  // ETH TXs, built and checked in eth/offline-eth.ts.
  CoinType.ETH,
  CoinType.USDT,
  CoinType.USDC,
];

export function canSignWithSafe(coin: CoinType): boolean {
  return SAFE_SIGNABLE.includes(coin);
}

/**
 * Smallest output Safe makes: a payment below it is dust, and so is change, which then goes to the
 * fee. BCH and BTC nodes relay exactly 546. Matches Safe's TxChain.minOutput.
 */
export const DUST: Partial<Record<CoinType, number>> = {
  [CoinType.FCH]: 1000,
  [CoinType.BCH]: 546,
  [CoinType.BTC]: 546,
  [CoinType.DOGE]: 1000001, // over 0.01 DOGE, as Safe still requires
};

/** Highest fee rate Safe signs, in sat/byte (sat/vB on BTC): Safe's TxChain.maxFeeRate. */
export const SAFE_MAX_FEE_RATE: Partial<Record<CoinType, number>> = {
  [CoinType.FCH]: 50,
  [CoinType.BCH]: 50,
  [CoinType.BTC]: 200,
  [CoinType.DOGE]: 10000, // koinu/byte: 0.1 DOGE per KB, 10x the default
};

export function safeMaxFeeRate(coin: CoinType): number {
  return SAFE_MAX_FEE_RATE[coin] ?? 50;
}

/**
 * True if an input of `owner` is signed with the legacy digest, which doesn't commit to its
 * value, so Safe needs its previous TX: a classic 1… coin on BTC, every coin on DOGE.
 */
export function needsPrevTx(coin: CoinType, owner: string, sender: string): boolean {
  return coin === CoinType.DOGE || (coin === CoinType.BTC && owner !== sender);
}

/** A BTC P2WPKH output script: OP_0 <20-byte key hash>. */
function isP2wpkh(script: Uint8Array): boolean {
  return script.length === 22 && script[0] === 0x00 && script[1] === 0x14;
}

/** The classic P2PKH script of the key behind a P2WPKH script. */
function classicOf(p2wpkh: Uint8Array): Uint8Array {
  return new Uint8Array([0x76, 0xa9, 0x14, ...p2wpkh.slice(2), 0x88, 0xac]);
}

export interface SafeRequestCash {
  birthTxId: string;
  birthIndex: number;
  value: number;
  owner: string;
}

export interface SafeRequest {
  ver: '2';
  chain: string;
  sender: string;
  inputs: SafeRequestCash[];
  outputs: {owner: string; value: number}[];
  changeTo: string;
  /** Coin per KB, as Safe reads it. */
  feeRate: number;
  /** BTC: the previous TX (hex) of each classic 1… input, by txid; DOGE: of every input. */
  prevTxs?: Record<string, string>;
}

// --- Addresses ---

/** The output script paying `address` on `coin`; throws for anything else. */
export function outputScript(coin: CoinType, address: string): Uint8Array {
  if (!canSignWithSafe(coin)) throw new Error(`Safe can't sign ${coin} yet`);
  return addressToScript(coin, address);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// --- Request ---

/** sat/byte → coin per KB, Safe's unit. */
export function satPerByteToCoinPerKb(satPerByte: number): number {
  return Number((satPerByte / 100000).toFixed(8));
}

export function buildSafeRequest(params: {
  coin: CoinType;
  fromAddress: string;
  toAddress: string;
  amountSats: number;
  satPerByte: number;
  utxos: TxInput[];
}): {request: SafeRequest; json: string; maxFee: number; needPrevTxs: string[]} {
  const {coin, fromAddress, toAddress, amountSats, satPerByte, utxos} = params;
  if (!canSignWithSafe(coin)) throw new Error(`Safe can't sign ${coin} yet`);
  outputScript(coin, toAddress); // throws on a bad address
  const fromScript = outputScript(coin, fromAddress);
  if (coin === CoinType.BTC && !isP2wpkh(fromScript)) {
    throw new Error('Safe signs BTC from the bc1q… address only');
  }
  if (!Number.isInteger(amountSats) || amountSats < (DUST[coin] ?? 546)) {
    throw new Error('Amount is too small (dust)');
  }
  const maxRate = safeMaxFeeRate(coin);
  // Safe's TxChain.minFeeRate: 1 sat/byte, 1000 koinu/byte (0.01 DOGE/KB) on DOGE.
  const minRate = coin === CoinType.DOGE ? 1000 : 1;
  if (!Number.isInteger(satPerByte) || satPerByte < minRate || satPerByte > maxRate) {
    const unit = coin === CoinType.BTC ? 'sat/vB' : coin === CoinType.DOGE ? 'koinu/byte' : 'sat/byte';
    throw new Error(`Fee rate must be ${minRate}–${maxRate} ${unit}`);
  }

  let spendable = utxos;
  let selection: {selected: TxInput[]; fee: number};
  // Each coin's address: the sender, or on BTC possibly the classic 1… of the same key.
  let ownerOf = (_u: TxInput): string => fromAddress;
  if (coin === CoinType.BTC) {
    const classicScript = classicOf(fromScript);
    const classicAddress = scriptToBtcClassic(classicScript);
    const isClassic = (u: TxInput) => !!u.scriptPubKey && sameBytes(hexToBytes(u.scriptPubKey), classicScript);
    // The key's coins only; a coin without its script is taken as the bc1q… one it was listed for.
    spendable = utxos.filter(
      u => !u.scriptPubKey || sameBytes(hexToBytes(u.scriptPubKey), fromScript) || isClassic(u),
    );
    ownerOf = u => (isClassic(u) ? classicAddress : fromAddress);
    // Safe: 11 vB + 68 per bc1q… input, 148 per classic one + outputs (31–43 vB) + 31
    // change. The same input sizes and 3 x 34 + 10 for the rest stay above that.
    selection = selectUTXOs(spendable, amountSats, satPerByte, 3, u => (isClassic(u) ? 148 : 68));
  } else {
    // MyCoins' estimate (148 B per input) is above Safe's (141 B for a Schnorr
    // input), so the coins picked here always cover the fee Safe will charge.
    selection = selectUTXOs(spendable, amountSats, satPerByte, 2);
  }
  const {selected, fee} = selection;

  const request: SafeRequest = {
    ver: '2',
    chain: coin,
    sender: fromAddress,
    inputs: selected.map(u => ({
      birthTxId: u.txid,
      birthIndex: u.vout,
      value: u.value,
      owner: ownerOf(u),
    })),
    outputs: [{owner: toAddress.trim(), value: amountSats}],
    changeTo: fromAddress,
    feeRate: satPerByteToCoinPerKb(satPerByte),
  };
  // Change that cannot pay for its own output goes to the fee, so the fee stays below the
  // estimate plus the smallest output.
  const needPrevTxs = [
    ...new Set(
      request.inputs.filter(i => needsPrevTx(coin, i.owner, fromAddress)).map(i => i.birthTxId.toLowerCase()),
    ),
  ];
  return {request, json: JSON.stringify(request), maxFee: fee + (DUST[coin] ?? 546), needPrevTxs};
}

/**
 * Adds the previous TXs of the request's classic BTC inputs, checking each one is the
 * coin it claims (Safe checks again): it hashes to the txid, and its output pays the
 * input's address exactly the input's value.
 */
export function attachPrevTxs<T extends {request: SafeRequest; json: string}>(
  built: T,
  prevTxs: Record<string, string>,
): T {
  const kept: Record<string, string> = {};
  const coin = built.request.chain as CoinType;
  for (const inp of built.request.inputs) {
    if (!needsPrevTx(coin, inp.owner, built.request.sender)) continue;
    const id = inp.birthTxId.toLowerCase();
    const hex = prevTxs[id] ?? prevTxs[inp.birthTxId];
    if (!hex) throw new Error(`Previous transaction ${id} is missing`);
    const prev = parseTx(hexToBytes(hex.trim()));
    const out = prev.outputs[inp.birthIndex];
    if (
      prev.txid !== id ||
      !out ||
      out.value !== inp.value ||
      !sameBytes(out.script, addressToScript(coin, inp.owner))
    ) {
      throw new Error(`Previous transaction ${id} doesn't match the coin`);
    }
    kept[id] = hex.trim().toLowerCase();
  }
  const request = {...built.request, prevTxs: kept};
  return {...built, request, json: JSON.stringify(request)};
}

function scriptToBtcClassic(script: Uint8Array): string {
  return toBase58Check(script.slice(3, 23), 0x00);
}

/**
 * The request as QR text: one code when it fits comfortably, else chunks Safe
 * joins in order (plain text, no headers, as Safe's own QrPages).
 */
/**
 * Splits text into QR codes of at most `chunk` characters, Safe's own size (its
 * QRCodeGenerator makes 400-character codes), which phone cameras read off a screen
 * reliably. A big TX becomes several codes, scanned in order.
 */
export function qrChunks(text: string, single = 400, chunk = 400): string[] {
  if (text.length <= single) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += chunk) out.push(text.slice(i, i + chunk));
  return out;
}

// --- Signed TX ---

export interface ParsedTx {
  version: number;
  inputs: {txid: string; vout: number; scriptSig: Uint8Array; sequence: number; witness: Uint8Array[]}[];
  outputs: {value: number; script: Uint8Array}[];
  locktime: number;
  /** Hash of the serialization without witnesses (BIP141). */
  txid: string;
}

/**
 * Parses one TX, legacy (FCH, BCH, BTC) or with BTC SegWit witnesses (BIP144:
 * marker 00, flag 01, witnesses after the outputs); throws unless it is exactly one TX.
 */
export function parseTx(bytes: Uint8Array): ParsedTx {
  let p = 0;
  const need = (n: number) => {
    if (p + n > bytes.length) throw new Error('Transaction is incomplete');
  };
  const u8 = () => {
    need(1);
    return bytes[p++];
  };
  const u32 = () => {
    need(4);
    const v = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24);
    p += 4;
    return v >>> 0;
  };
  const u64 = () => {
    const lo = u32();
    const hi = u32();
    if (hi >= 0x200000) throw new Error('Value out of range');
    return hi * 0x100000000 + lo;
  };
  const varint = () => {
    const b = u8();
    if (b < 0xfd) return b;
    if (b === 0xfd) {
      need(2);
      const v = bytes[p] | (bytes[p + 1] << 8);
      p += 2;
      return v;
    }
    if (b === 0xfe) return u32();
    throw new Error('Count too large');
  };
  const take = (n: number) => {
    need(n);
    const s = bytes.slice(p, p + n);
    p += n;
    return s;
  };

  const version = u32();
  const segwit = bytes.length > 6 && bytes[4] === 0x00 && bytes[5] === 0x01;
  if (segwit) p += 2;
  const bodyStart = p;
  const nIn = varint();
  if (nIn === 0) throw new Error('No inputs: not a transaction');
  const inputs: ParsedTx['inputs'] = [];
  for (let i = 0; i < nIn; i++) {
    const txid = bytesToHex(take(32).reverse());
    const vout = u32();
    const scriptSig = take(varint());
    const sequence = u32();
    inputs.push({txid, vout, scriptSig, sequence, witness: []});
  }
  const nOut = varint();
  const outputs = [];
  for (let i = 0; i < nOut; i++) {
    const value = u64();
    const script = take(varint());
    outputs.push({value, script});
  }
  const bodyEnd = p;
  if (segwit) {
    for (const inp of inputs) {
      const n = varint();
      for (let j = 0; j < n; j++) inp.witness.push(take(varint()));
    }
    if (inputs.every(i => i.witness.length === 0)) throw new Error('SegWit marker without witnesses');
  }
  const locktime = u32();
  if (p !== bytes.length) throw new Error('Extra bytes after the transaction');
  const stripped = segwit
    ? new Uint8Array([...bytes.slice(0, 4), ...bytes.slice(bodyStart, bodyEnd), ...bytes.slice(p - 4, p)])
    : bytes;
  const txid = bytesToHex(doubleSha256(stripped).reverse());
  return {version, inputs, outputs, locktime, txid};
}

/** True once `hex` is one whole UTXO-chain transaction. */
export function isWholeTx(hex: string): boolean {
  try {
    parseTx(hexToBytes(hex));
    return true;
  } catch {
    return false;
  }
}

/**
 * Joins scanned parts; `complete` once they form one whole transaction (by default a
 * UTXO-chain one; ETH passes its own test).
 */
export function joinSignedParts(
  parts: string[],
  isWhole: (hex: string) => boolean = isWholeTx,
): {hex: string; complete: boolean} {
  const hex = parts.map(s => s.trim()).join('');
  if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2 !== 0) return {hex, complete: false};
  return {hex, complete: isWhole(hex)};
}

/**
 * Signed-TX codes read from images come in whatever order the images were picked.
 * Finds the order whose join is exactly one TX: the given order first, then every
 * other order (only for a few codes; Safe makes one code per 400 characters).
 */
export function orderSignedParts(
  parts: string[],
  isWhole: (hex: string) => boolean = isWholeTx,
): {hex: string; complete: boolean} {
  const clean = parts.map(p => p.replace(/\s+/g, '')).filter(p => p.length > 0);
  const asGiven = joinSignedParts(clean, isWhole);
  if (asGiven.complete || clean.length < 2 || clean.length > 7) return asGiven;
  const used = new Array(clean.length).fill(false);
  const pick: string[] = [];
  let found: string | null = null;
  const walk = (): void => {
    if (found !== null) return;
    if (pick.length === clean.length) {
      const j = joinSignedParts(pick, isWhole);
      if (j.complete) found = j.hex;
      return;
    }
    for (let i = 0; i < clean.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      pick.push(clean[i]);
      walk();
      pick.pop();
      used[i] = false;
    }
  };
  walk();
  return found !== null ? {hex: found, complete: true} : asGiven;
}

/**
 * Checks Safe's signed TX against the request before it is broadcast: the same
 * inputs in the same order, each signed; the requested payments first, exactly;
 * then at most one change output back to `changeTo`; fee within the estimate.
 */
export function checkSignedTx(
  hex: string,
  request: SafeRequest,
  coin: CoinType,
  maxFee: number,
): {txid: string; fee: number; change: number} {
  const tx = parseTx(hexToBytes(hex.trim()));

  if (tx.inputs.length !== request.inputs.length) throw new Error('Signed TX spends different coins');
  tx.inputs.forEach((inp, i) => {
    const want = request.inputs[i];
    if (inp.txid.toLowerCase() !== want.birthTxId.toLowerCase() || inp.vout !== want.birthIndex) {
      throw new Error('Signed TX spends different coins');
    }
    const classic = coin === CoinType.BTC && want.owner !== request.sender;
    const signed = coin === CoinType.BTC && !classic
      ? inp.witness.length === 2 && inp.scriptSig.length === 0 // P2WPKH: [signature, pubkey]
      : inp.scriptSig.length > 0 && inp.witness.length === 0; // <signature> <pubkey>
    if (!signed) throw new Error('Signed TX has an unsigned input');
  });

  const n = request.outputs.length;
  if (tx.outputs.length < n || tx.outputs.length > n + 1) throw new Error('Signed TX has unexpected outputs');
  request.outputs.forEach((want, i) => {
    const got = tx.outputs[i];
    if (got.value !== want.value || !sameBytes(got.script, outputScript(coin, want.owner))) {
      throw new Error('Signed TX pays someone or something else');
    }
  });
  let change = 0;
  if (tx.outputs.length === n + 1) {
    const c = tx.outputs[n];
    if (!sameBytes(c.script, outputScript(coin, request.changeTo))) {
      throw new Error('Signed TX sends change elsewhere');
    }
    change = c.value;
  }

  const totalIn = request.inputs.reduce((s, c) => s + c.value, 0);
  const totalOut = tx.outputs.reduce((s, o) => s + o.value, 0);
  const fee = totalIn - totalOut;
  if (fee < 0 || fee > maxFee) throw new Error(`Unexpected fee: ${fee}`);
  return {txid: tx.txid, fee, change};
}
