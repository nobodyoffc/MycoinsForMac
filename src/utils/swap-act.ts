// The swap service decides what a deposit means from its amount: it rounds the
// amount to 8 decimals (HALF_UP) and reads the last 3 digits
// (NaSaSwap StartSwap.checkAct / ParseTools.getLast3):
//   ...111 -> add liquidity, ...222 -> withdraw liquidity, ...999 -> donate.
// Anything else is a swap. A swap screen must never send one of these by accident.

export type SwapSpecialAct = 'addLp' | 'withdrawLp' | 'donate';

const ACTS: Record<string, SwapSpecialAct> = {
  '111': 'addLp',
  '222': 'withdrawLp',
  '999': 'donate',
};

/** Amount (decimal string, coin units) -> the special act it would trigger, if any. */
export function specialSwapAct(amount: string): SwapSpecialAct | null {
  const s = amount.trim();
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null;
  const [intPart = '', fracPart = ''] = s.split('.');
  let units = BigInt((intPart || '0') + fracPart.padEnd(8, '0').slice(0, 8));
  // HALF_UP on the 9th decimal, like BigDecimal.setScale(8, HALF_UP).
  if (fracPart.length > 8 && fracPart.charCodeAt(8) >= 53 /* '5' */) {
    units += 1n;
  }
  const last3 = (units % 1000n).toString().padStart(3, '0');
  return ACTS[last3] ?? null;
}

export const SWAP_ACT_SUFFIX: Record<SwapSpecialAct, string> = {
  addLp: '111',
  withdrawLp: '222',
  donate: '999',
};
