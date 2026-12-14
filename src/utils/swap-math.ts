// Constant-product (x*y=k) pricing as the swap service applies it. The dealer
// prices a deposit only when it processes it (after the required
// confirmations), against the pool as it is then, so every estimate here is a
// snapshot that other swaps processed first can move.

export interface SwapEstimate {
  outRaw: number; // after fees
  // Share of the value lost to moving the pool price, 0..1 (fees excluded):
  // the output is (1 - impact) times what the spot price would give.
  priceImpact: number;
}

export function estimateSwap(
  inPoolRaw: number,
  outPoolRaw: number,
  deltaInRaw: number,
  feeRate: number,
): SwapEstimate | null {
  if (inPoolRaw <= 0 || outPoolRaw <= 0 || deltaInRaw <= 0) return null;
  const k = inPoolRaw * outPoolRaw;
  const newOut = Math.floor(k / (inPoolRaw + deltaInRaw));
  const deltaOut = outPoolRaw - newOut;
  const outRaw = Math.max(0, Math.floor(deltaOut * (1 - feeRate)));
  return {outRaw, priceImpact: deltaInRaw / (inPoolRaw + deltaInRaw)};
}

// Price impact from which the swap screen warns, and from which it asks the
// user to confirm a second time.
export const IMPACT_WARN = 0.01;
export const IMPACT_HIGH = 0.05;

