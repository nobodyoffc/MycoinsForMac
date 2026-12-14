/**
 * BTC transactions spending native SegWit (P2WPKH, bc1q…) and classic (P2PKH, 1…)
 * coins of one key, in any mix.
 *
 * P2WPKH inputs are signed with the BIP143 digest, which commits to each input's
 * amount; P2PKH inputs with the legacy digest. When any input is SegWit the TX is
 * serialized with the BIP144 marker, flag and witnesses; its txid stays the hash of
 * the serialization without them.
 */
import {doubleSha256, hash160} from '../../crypto/hash';
import {sign} from '../../crypto/keys';
import {bytesToHex, hexToBytes} from '../../crypto/encoding';
import {TxWriter, TxInput, TxOutput, SignedTxResult, encodeDER, p2pkhScript} from '../utxo-common';

export const SIGHASH_ALL = 0x01;

export interface SegwitTx {
  version: number;
  inputs: {txid: string; vout: number; sequence: number}[];
  outputs: {value: number; script: Uint8Array}[];
  locktime: number;
}

export function isP2wpkhScript(s: Uint8Array): boolean {
  return s.length === 22 && s[0] === 0x00 && s[1] === 0x14;
}

export function isP2pkhScript(s: Uint8Array): boolean {
  return s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac;
}

function outpoints(tx: SegwitTx): Uint8Array {
  const w = new TxWriter();
  for (const i of tx.inputs) {
    w.writeReversedHash(i.txid);
    w.writeUint32LE(i.vout);
  }
  return w.toBytes();
}

function writeOutputs(w: TxWriter, tx: SegwitTx): void {
  for (const o of tx.outputs) {
    w.writeUint64LE(o.value);
    w.writeVarBytes(o.script);
  }
}

/** BIP143 signature digest of input `index`, spending `amount` with `scriptCode`. */
export function bip143Digest(
  tx: SegwitTx,
  index: number,
  scriptCode: Uint8Array,
  amount: number,
  sighashType: number = SIGHASH_ALL,
): Uint8Array {
  const hashPrevouts = doubleSha256(outpoints(tx));
  const seq = new TxWriter();
  for (const i of tx.inputs) seq.writeUint32LE(i.sequence);
  const hashSequence = doubleSha256(seq.toBytes());
  const outs = new TxWriter();
  writeOutputs(outs, tx);
  const hashOutputs = doubleSha256(outs.toBytes());

  const input = tx.inputs[index];
  const w = new TxWriter();
  w.writeUint32LE(tx.version);
  w.writeBytes(hashPrevouts);
  w.writeBytes(hashSequence);
  w.writeReversedHash(input.txid);
  w.writeUint32LE(input.vout);
  w.writeVarBytes(scriptCode);
  w.writeUint64LE(amount);
  w.writeUint32LE(input.sequence);
  w.writeBytes(hashOutputs);
  w.writeUint32LE(tx.locktime);
  w.writeUint32LE(sighashType);
  return doubleSha256(w.toBytes());
}

/** Legacy (pre-SegWit) SIGHASH_ALL digest of input `index` locked by `scriptPubKey`. */
export function legacyDigest(tx: SegwitTx, index: number, scriptPubKey: Uint8Array): Uint8Array {
  const w = new TxWriter();
  w.writeUint32LE(tx.version);
  w.writeVarInt(tx.inputs.length);
  tx.inputs.forEach((inp, j) => {
    w.writeReversedHash(inp.txid);
    w.writeUint32LE(inp.vout);
    w.writeVarBytes(j === index ? scriptPubKey : new Uint8Array(0));
    w.writeUint32LE(inp.sequence);
  });
  w.writeVarInt(tx.outputs.length);
  writeOutputs(w, tx);
  w.writeUint32LE(tx.locktime);
  w.writeUint32LE(SIGHASH_ALL);
  return doubleSha256(w.toBytes());
}

function derSig(digest: Uint8Array, privateKey: Uint8Array): Uint8Array {
  const compact = sign(digest, privateKey, {prehash: false}); // low-S, RFC6979
  const der = encodeDER(compact.slice(0, 32), compact.slice(32, 64));
  const out = new Uint8Array(der.length + 1);
  out.set(der);
  out[der.length] = SIGHASH_ALL;
  return out;
}

/** Rough virtual size: P2WPKH input 68 vB, P2PKH input 148 B, output 34 B, overhead 11. */
export function btcInputVsize(input: TxInput): number {
  return input.scriptPubKey && isP2wpkhScript(hexToBytes(input.scriptPubKey)) ? 68 : 148;
}

/**
 * Signs a BTC TX whose inputs are the key's P2WPKH and/or P2PKH coins. Every input
 * must carry its `scriptPubKey`, and it must pay this key; anything else throws.
 */
export function signBtcSegwitTransaction(
  inputs: TxInput[],
  outputs: TxOutput[],
  privateKey: Uint8Array,
  publicKey: Uint8Array,
  outputScript: (addr: string) => Uint8Array,
  version: number = 2,
  locktime: number = 0,
): SignedTxResult {
  const myHash = hash160(publicKey);
  const p2wpkh = new Uint8Array([0x00, 0x14, ...myHash]);
  const p2pkh = p2pkhScript(myHash);
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

  const tx: SegwitTx = {
    version,
    inputs: inputs.map(i => ({txid: i.txid, vout: i.vout, sequence: 0xffffffff})),
    outputs: outputs.map(o => ({value: o.value, script: outputScript(o.address)})),
    locktime,
  };

  const kinds = inputs.map(i => {
    if (!i.scriptPubKey) throw new Error('BTC input without its script');
    const s = hexToBytes(i.scriptPubKey);
    if (same(s, p2wpkh)) return 'segwit' as const;
    if (same(s, p2pkh)) return 'legacy' as const;
    throw new Error('BTC input does not belong to this key');
  });

  const scriptSigs: Uint8Array[] = [];
  const witnesses: Uint8Array[][] = [];
  kinds.forEach((kind, i) => {
    if (kind === 'segwit') {
      // scriptCode of P2WPKH is the P2PKH script of the same hash (BIP143).
      const sig = derSig(bip143Digest(tx, i, p2pkh, inputs[i].value), privateKey);
      scriptSigs.push(new Uint8Array(0));
      witnesses.push([sig, publicKey]);
    } else {
      const sig = derSig(legacyDigest(tx, i, p2pkh), privateKey);
      const ss = new TxWriter();
      ss.writeVarBytes(sig);
      ss.writeVarBytes(publicKey);
      scriptSigs.push(ss.toBytes());
      witnesses.push([]);
    }
  });

  const hasWitness = kinds.includes('segwit');
  const body = (withWitness: boolean) => {
    const w = new TxWriter();
    w.writeUint32LE(tx.version);
    if (withWitness) {
      w.writeUint8(0x00); // marker
      w.writeUint8(0x01); // flag
    }
    w.writeVarInt(tx.inputs.length);
    tx.inputs.forEach((inp, i) => {
      w.writeReversedHash(inp.txid);
      w.writeUint32LE(inp.vout);
      w.writeVarBytes(scriptSigs[i]);
      w.writeUint32LE(inp.sequence);
    });
    w.writeVarInt(tx.outputs.length);
    writeOutputs(w, tx);
    if (withWitness) {
      for (const items of witnesses) {
        w.writeVarInt(items.length);
        for (const item of items) w.writeVarBytes(item);
      }
    }
    w.writeUint32LE(tx.locktime);
    return w.toBytes();
  };

  const raw = body(hasWitness);
  const txidBytes = doubleSha256(body(false));
  return {txid: bytesToHex(Uint8Array.from(txidBytes).reverse()), rawHex: bytesToHex(raw)};
}
