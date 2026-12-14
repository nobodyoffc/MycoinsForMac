/**
 * Unified send service that handles building, signing, and broadcasting
 * transactions for all supported coin types.
 */

import {btcAddressPair} from '../crypto/address';
import {addressToScript} from './address-script';
import {bytesToHex} from '../crypto/encoding';
import {CoinType} from './types';
import {COINS} from './registry';
import {TxInput} from './utxo-common';
import {buildBtcTransaction} from './btc/tx-builder';
import {btcInputVsize} from './btc/segwit';
import {buildBchTransaction} from './bch/tx-builder';
import {buildFchTransaction} from './fch/tx-builder';
import {buildDogeTransaction} from './doge/tx-builder';
import {buildEthTransfer} from './eth/tx-builder';
import {buildErc20Transfer, ERC20_CONTRACTS} from './erc20/tx-builder';
import {getProvider} from '../api/api-registry';
import {getT} from '../i18n';
import {DUST} from './offline-sign';

export interface SendParams {
  coin: CoinType;
  fromAddress: string;
  toAddress: string;
  amount: string; // human-readable amount (e.g. "0.5")
  privateKey: Uint8Array;
  feeRate?: number; // sat/byte for UTXO, ignored for ETH
  opReturn?: string; // optional OP_RETURN text (FCH only)
  /**
   * BTC: spend only `fromAddress`'s coins (a swap pays from the address the user picked).
   * Otherwise a BTC send spends the key's bc1q… and 1… coins alike.
   */
  spendOnlyFrom?: boolean;
  /** UTXO coins: spend exactly these coins (a "Max" send) instead of fetching them. */
  utxos?: TxInput[];
}

export interface SendResult {
  txid: string;
  rawHex: string;
}

function parseAmount(amount: string, decimals: number): bigint {
  const parts = amount.split('.');
  const intPart = parts[0] || '0';
  let fracPart = parts[1] || '';
  fracPart = fracPart.padEnd(decimals, '0').slice(0, decimals);
  return BigInt(intPart + fracPart);
}

/** Raw units (sat, wei, …) as a plain decimal amount: 123450000 with 8 decimals → "1.2345". */
export function amountFromRaw(raw: bigint | number | string, decimals: number): string {
  const digits = BigInt(raw).toString().padStart(decimals + 1, '0');
  const intPart = digits.slice(0, digits.length - decimals);
  const fracPart = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return fracPart ? `${intPart}.${fracPart}` : intPart;
}

/** Most coins one TX spends; FCH's server picks at most this many too. */
export const MAX_SEND_INPUTS = 200;

/**
 * "Max" for a UTXO coin: the coins to spend and what they send to one recipient at
 * `satPerByte`, after the fee. It uses the size model of the send path, so coin
 * selection then takes every one of these coins and leaves no change:
 * - each coin adds 148 B (BTC: 68 vB for bc1q…, 148 for 1…); a coin worth no more
 *   than the fee it adds is left out;
 * - outputs: recipient + change at 34 B each + 10 B, and one more for Safe on BTC.
 * The largest MAX_SEND_INPUTS coins are used.
 */
export interface MaxUtxoPlan {
  utxos: TxInput[]; // the coins spent
  amountSats: number; // sent to the recipient
  fee: number; // spent coins − amount
  listedTotal: number; // every coin the server listed
  small: {count: number; value: number}; // left out: each worth no more than the fee it adds
  over: {count: number; value: number}; // left out: beyond the largest MAX_SEND_INPUTS
}

export function maxUtxoSend(
  coin: CoinType,
  utxos: TxInput[],
  satPerByte: number,
  forSafe: boolean,
): MaxUtxoPlan {
  const inputSize = (u: TxInput) => (coin === CoinType.BTC ? btcInputVsize(u) : 148);
  const outputCount = coin === CoinType.BTC && forSafe ? 3 : 2;
  const sum = (list: TxInput[]) => list.reduce((s, u) => s + u.value, 0);
  // A coin listed twice (pages that overlap) would make the TX invalid: count it once.
  const seen = new Set<string>();
  utxos = utxos.filter(u => {
    const id = `${u.txid.toLowerCase()}:${u.vout}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const worth = utxos.filter(u => u.value > inputSize(u) * satPerByte).sort((a, b) => b.value - a.value);
  const small = utxos.filter(u => !worth.includes(u));
  const spend = worth.slice(0, MAX_SEND_INPUTS);
  const over = worth.slice(MAX_SEND_INPUTS);
  const total = sum(spend);
  const size = spend.reduce((s, u) => s + inputSize(u), 0) + outputCount * 34 + 10;
  const amountSats = total - size * satPerByte;
  if (spend.length === 0 || amountSats <= (DUST[coin] ?? 546)) {
    throw new Error(getT()('send.insufficientFunds'));
  }
  return {
    utxos: spend,
    amountSats,
    fee: total - amountSats,
    listedTotal: sum(utxos),
    small: {count: small.length, value: sum(small)},
    over: {count: over.length, value: sum(over)},
  };
}

/**
 * "Max" for ETH and tokens, in raw units: a token's whole balance; for ETH the
 * balance less the most a 21000-gas transfer can cost, with 10% room for the gas price
 * to rise before the send.
 */
export async function maxAccountSend(coin: CoinType, balanceRaw: string): Promise<bigint> {
  const balance = BigInt(balanceRaw || '0');
  if (coin !== CoinType.ETH) return balance;
  const provider: any = getProvider(coin);
  const gas = await provider.getGasPrice();
  const max = balance - (21000n * gas.maxFeePerGas * 11n) / 10n;
  if (max <= 0n) throw new Error(getT()('send.insufficientFunds'));
  return max;
}

export async function sendTransaction(params: SendParams): Promise<SendResult> {
  const config = COINS[params.coin];
  const provider = getProvider(params.coin);

  if (config.model === 'utxo') {
    return sendUTXO(params, provider);
  } else {
    return sendETH(params, provider);
  }
}

// Minimum (network relay floor) fee rates per coin, in sat/byte (koinu/byte for DOGE).
// DOGE's min relay fee is ~0.01 DOGE/KB = 1,000,000 koinu / 1000 bytes = 1000 koinu/byte.
// (The old value of 10 was 100x too low, producing TXs that no node would relay.)
// BTC/BCH/FCH: 1 sat/byte is usually enough.
const MIN_FEE_RATES: Partial<Record<CoinType, number>> = {
  [CoinType.DOGE]: 1000, // 0.01 DOGE per KB
  [CoinType.BTC]: 1,
  [CoinType.BCH]: 1,
  [CoinType.FCH]: 1,
};

// Default fee rate used when the user hasn't chosen one. The Settings screen and
// Send screen seed their inputs from here. Kept at or above the network floor.
export const DEFAULT_FEE_RATES: Partial<Record<CoinType, number>> = {
  ...MIN_FEE_RATES,
  [CoinType.BTC]: 2,
};

/** Network relay floor for a coin (sat/byte). User fee rates are clamped to this. */
export function getMinFeeRate(coin: CoinType): number {
  return MIN_FEE_RATES[coin] || 1;
}

/**
 * Estimate the absolute fee (in sat/koinu) for a typical UTXO transaction.
 * Mirrors the size model in utxo-common.selectUTXOs: ~148 B/input + ~34 B/output + 10 B overhead.
 */
export function estimateUtxoFee(
  feeRate: number,
  numInputs: number = 1,
  numOutputs: number = 2,
): number {
  const estimatedSize = numInputs * 148 + numOutputs * 34 + 10;
  return Math.ceil(estimatedSize * feeRate);
}

/**
 * Spendable coins of `address`. For FCH the server selects enough cashes for
 * amount + fee (max 200 inputs): an address can hold far more than one listing returns.
 */
export async function fetchUtxos(
  coin: CoinType,
  address: string,
  amount: string,
  spendOnlyFrom: boolean = false,
): Promise<any[]> {
  const provider: any = getProvider(coin);
  if (coin === CoinType.BTC) {
    // The key's bc1q… and 1… addresses share one hash160: list both, and tag each coin
    // with the script of the address it was listed for (the signer picks the digest by it).
    const pair = btcAddressPair(address);
    const addrs = spendOnlyFrom || !pair ? [address] : [pair.segwit, pair.legacy];
    const lists = await Promise.all(
      addrs.map(async a => {
        const script = bytesToHex(addressToScript(CoinType.BTC, a));
        return ((await provider.getUTXOs(a)) as any[]).map(u => ({...u, scriptPubKey: script}));
      }),
    );
    return lists.flat();
  }
  return coin === CoinType.FCH
    ? provider.getUTXOs(address, {amount, outputSize: 2})
    : provider.getUTXOs(address);
}

/** The serialized TX with `txid` on `coin`'s network (hex). */
export async function fetchRawTx(coin: CoinType, txid: string): Promise<string> {
  const provider: any = getProvider(coin);
  if (!provider.getRawTransaction) throw new Error(`No raw transactions from this ${coin} server`);
  return provider.getRawTransaction(txid);
}

/** Broadcasts a signed raw TX on `coin`'s network; returns the txid. */
export async function broadcastRaw(coin: CoinType, rawHex: string): Promise<string> {
  return getProvider(coin).broadcastTransaction(rawHex);
}

/** A typed amount in the coin's smallest unit, exactly (wei need more than a Number holds). */
export function parseAmountRaw(amount: string, coin: CoinType): bigint {
  return parseAmount(amount.trim(), COINS[coin].decimals);
}

/** Nonce and gas prices for an ETH TX from `address` (USDT and USDC TXs are ETH TXs). */
export async function fetchEthTxParams(
  coin: CoinType,
  address: string,
): Promise<{nonce: number; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint}> {
  const provider: any = getProvider(coin);
  const [nonce, gas] = await Promise.all([provider.getNonce(address), provider.getGasPrice()]);
  return {nonce, maxFeePerGas: gas.maxFeePerGas, maxPriorityFeePerGas: gas.maxPriorityFeePerGas};
}

export function parseAmountSats(amount: string, coin: CoinType): number {
  return Number(parseAmount(amount, COINS[coin].decimals));
}

async function sendUTXO(params: SendParams, provider: any): Promise<SendResult> {
  const minFeeRate = MIN_FEE_RATES[params.coin] || 1;
  const feeRate = Math.max(params.feeRate || minFeeRate, minFeeRate);
  const {coin, fromAddress, toAddress, amount, privateKey, opReturn} = params;
  const config = COINS[coin];

  console.log(`[sendUTXO] ${coin}: from=${fromAddress}, to=${toAddress}, amount=${amount}`);

  // 1. Fetch UTXOs.
  const utxos = params.utxos ?? (await fetchUtxos(coin, fromAddress, amount, params.spendOnlyFrom));
  console.log(`[sendUTXO] ${coin}: got ${utxos.length} UTXOs`);
  if (utxos.length === 0) {
    throw new Error(getT()('send.noCash'));
  }

  const txInputs: TxInput[] = utxos.map((u: any) => ({
    txid: u.txid,
    vout: u.vout,
    value: u.value,
    scriptPubKey: u.scriptPubKey || undefined,
  }));
  console.log(`[sendUTXO] ${coin}: UTXOs:`, txInputs.map(u => `${u.txid.substring(0, 8)}...:${u.vout}=${u.value}`).join(', '));

  const amountSats = Number(parseAmount(amount, config.decimals));
  console.log(`[sendUTXO] ${coin}: amountSats=${amountSats}, decimals=${config.decimals}`);
  const recipients = [{address: toAddress, value: amountSats}];

  // 2. Build and sign
  let result;
  switch (coin) {
    case CoinType.BTC:
      result = buildBtcTransaction({
        utxos: txInputs, recipients, changeAddress: fromAddress,
        feeRate, privateKey,
      });
      break;
    case CoinType.BCH:
      result = buildBchTransaction({
        utxos: txInputs, recipients, changeAddress: fromAddress,
        feeRate, privateKey,
      });
      break;
    case CoinType.FCH:
      result = buildFchTransaction({
        utxos: txInputs, recipients, changeAddress: fromAddress,
        feeRate, privateKey, opReturn,
      });
      break;
    case CoinType.DOGE:
      result = buildDogeTransaction({
        utxos: txInputs, recipients, changeAddress: fromAddress,
        feeRate, privateKey,
      });
      break;
    default:
      throw new Error(`Unsupported UTXO coin: ${coin}`);
  }

  console.log(`[sendUTXO] ${coin}: TX built, txid=${result.txid}, rawHex length=${result.rawHex.length}`);
  console.log(`[sendUTXO] ${coin}: rawHex=${result.rawHex.substring(0, 100)}...`);

  // 3. Broadcast
  try {
    const txid = await provider.broadcastTransaction(result.rawHex);
    console.log(`[sendUTXO] ${coin}: Broadcast OK, txid=${txid}`);
    return {txid, rawHex: result.rawHex};
  } catch (err: any) {
    console.log(`[sendUTXO] ${coin}: Broadcast FAILED: ${err.message}`);
    throw err;
  }
}

async function sendETH(params: SendParams, provider: any): Promise<SendResult> {
  const {coin, fromAddress, toAddress, amount, privateKey} = params;
  const config = COINS[coin];

  // 1. Fetch nonce and gas
  const nonce = await provider.getNonce(fromAddress);
  const gas = await provider.getGasPrice();

  const amountRaw = parseAmount(amount, config.decimals);

  let result;
  if (coin === CoinType.ETH) {
    // Native ETH transfer
    result = buildEthTransfer({
      chainId: 1,
      nonce,
      to: toAddress,
      value: amountRaw,
      maxPriorityFeePerGas: gas.maxPriorityFeePerGas,
      maxFeePerGas: gas.maxFeePerGas,
      privateKey,
    });
  } else {
    // ERC-20 transfer (USDT or USDC)
    const contractAddress = config.contractAddress;
    if (!contractAddress) {
      throw new Error(`No contract address for ${coin}`);
    }
    result = buildErc20Transfer({
      chainId: 1,
      nonce,
      contractAddress,
      toAddress,
      amount: amountRaw,
      maxPriorityFeePerGas: gas.maxPriorityFeePerGas,
      maxFeePerGas: gas.maxFeePerGas,
      privateKey,
    });
  }

  // 2. Broadcast
  const txid = await provider.broadcastTransaction(result.rawHex);
  return {txid, rawHex: result.rawHex};
}
