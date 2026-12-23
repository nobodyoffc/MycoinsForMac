import {btcInputVsize, signBtcSegwitTransaction} from './segwit';
import {addressToScript} from '../address-script';
import {CoinType} from '../types';
import {getPublicKey} from '../../crypto/keys';
import {
  TxInput,
  TxOutput,
  SignedTxResult,
  selectUTXOs,
} from '../utxo-common';

function scriptBtcOutput(address: string): Uint8Array {
  return addressToScript(CoinType.BTC, address);
}

export function buildBtcTransaction(params: {
  utxos: TxInput[];
  recipients: TxOutput[];
  changeAddress: string;
  feeRate: number;
  privateKey: Uint8Array;
}): SignedTxResult {
  const {utxos, recipients, changeAddress, feeRate, privateKey} = params;
  const publicKey = getPublicKey(privateKey, true);

  const totalSend = recipients.reduce((s, r) => s + r.value, 0);
  const {selected, fee} = selectUTXOs(utxos, totalSend, feeRate, recipients.length + 1, btcInputVsize);

  const totalInput = selected.reduce((s, u) => s + u.value, 0);
  const change = totalInput - totalSend - fee;

  const outputs: TxOutput[] = [...recipients];
  if (change >= 546) {
    outputs.push({address: changeAddress, value: change});
  } else if (change > fee * 5) {
    throw new Error(
      `Change ${change} satoshis would be lost as fee. Adjust the amount.`,
    );
  }

  // Inputs may be the key's bc1q… and 1… coins in any mix (each carries its script).
  return signBtcSegwitTransaction(selected, outputs, privateKey, publicKey, scriptBtcOutput);
}
