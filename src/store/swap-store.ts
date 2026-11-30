import {create} from 'zustand';
import {load, Store} from '@tauri-apps/plugin-store';
import {CoinType, Transaction} from '../coins/types';
import {getProvider} from '../api/api-registry';

// Swaps are tracked purely from on-chain data: the deposit (leg 1) by its txid
// in the sender's history, the payout (leg 2) by a new incoming tx on the
// receive address. The swap service itself is never queried for status.

const SWAPS_FILE = 'swaps.json';
const SWAPS_KEY = 'orders';

// No payout seen after this long -> suggest checking with the service provider.
export const SWAP_STALE_MS = 6 * 60 * 60 * 1000;
// Stop polling open orders after this long; they stay visible.
const SWAP_TRACK_MAX_MS = 7 * 24 * 60 * 60 * 1000;
// Incoming tx counts as the payout if its amount is within this band of the
// estimate (the dealer prices at processing time, so it can drift).
const PAYOUT_MIN_RATIO = 0.5;
const PAYOUT_MAX_RATIO = 1.5;
// Tolerance for clock skew between this machine and block timestamps.
const TIME_SKEW_S = 10 * 60;

export interface SwapOrder {
  id: string; // = deposit txid
  keyId: string;
  createdAt: number; // ms

  serviceId: string;
  serviceName: string;
  dealer: string;
  gTick: string;
  mTick: string;

  // Leg 1: user -> pool
  sendCoin: CoinType;
  sendAddress: string;
  sendAmountRaw: string;
  poolAddress: string;
  confirmsNeeded: number;
  depositSeen: boolean;
  depositConfirms: number;

  // Leg 2: pool -> user
  receiveCoin: CoinType;
  receiveAddress: string;
  expectedRaw: string;
  // Incoming txids already on the receive address before the deposit; any of
  // these can never be the payout. null = snapshot failed, rely on time only.
  baselineTxids: string[] | null;
  payoutTxid?: string;
  payoutRaw?: string;
  completedAt?: number;

  dismissedAt?: number;
  lastCheckedAt?: number;
}

export type SwapStatus =
  | 'broadcast' // deposit not yet visible on chain
  | 'processing' // deposit on chain, waiting for payout
  | 'stale' // no payout after SWAP_STALE_MS
  | 'completed'
  | 'closed'; // user dismissed it

export function swapStatus(o: SwapOrder, now = Date.now()): SwapStatus {
  if (o.payoutTxid) return 'completed';
  if (o.dismissedAt) return 'closed';
  if (now - o.createdAt > SWAP_STALE_MS) return 'stale';
  return o.depositSeen ? 'processing' : 'broadcast';
}

export function isOpen(o: SwapOrder): boolean {
  return !o.payoutTxid && !o.dismissedAt;
}

let storePromise: Promise<Store> | null = null;
function getStore(): Promise<Store> {
  if (!storePromise) {
    storePromise = load(SWAPS_FILE, {autoSave: false, defaults: {}});
  }
  return storePromise;
}

async function persist(orders: SwapOrder[]): Promise<void> {
  try {
    const store = await getStore();
    await store.set(SWAPS_KEY, orders);
    await store.save();
  } catch (err) {
    console.warn('[Swaps] save failed:', (err as Error).message);
  }
}

/** Incoming txids currently on `address`, for the payout baseline. */
export async function snapshotIncoming(
  coin: CoinType,
  address: string,
): Promise<string[] | null> {
  try {
    const txs = await getProvider(coin).getTransactionHistory(address);
    return txs.filter(t => t.direction === 'in').map(t => t.txid);
  } catch {
    return null;
  }
}

function findPayout(
  order: SwapOrder,
  history: Transaction[],
  claimed: Set<string>,
): Transaction | undefined {
  const expected = Number(order.expectedRaw);
  const baseline = new Set(order.baselineTxids ?? []);
  const sinceS = Math.floor(order.createdAt / 1000) - TIME_SKEW_S;
  const candidates = history.filter(t => {
    if (t.direction !== 'in') return false;
    if (t.txid === order.id || baseline.has(t.txid) || claimed.has(t.txid)) {
      return false;
    }
    // timestamp 0 = unknown/unconfirmed; only the baseline can exclude it.
    if (t.timestamp > 0 && t.timestamp < sinceS) return false;
    if (expected > 0) {
      const amt = Number(t.amount);
      if (amt < expected * PAYOUT_MIN_RATIO || amt > expected * PAYOUT_MAX_RATIO) {
        return false;
      }
    }
    return true;
  });
  // Histories are newest-first; the oldest qualifying tx is the likeliest.
  return candidates[candidates.length - 1];
}

interface SwapState {
  orders: SwapOrder[];
  loaded: boolean;
  checking: boolean;

  loadOrders: () => Promise<void>;
  addOrder: (order: SwapOrder) => void;
  dismissOrder: (id: string) => void;
  removeOrder: (id: string) => void;
  checkOrders: (keyId: string) => Promise<void>;
}

export const useSwapStore = create<SwapState>((set, get) => ({
  orders: [],
  loaded: false,
  checking: false,

  loadOrders: async () => {
    if (get().loaded) return;
    try {
      const store = await getStore();
      const data = await store.get<SwapOrder[]>(SWAPS_KEY);
      set({orders: Array.isArray(data) ? data : [], loaded: true});
    } catch (err) {
      console.warn('[Swaps] load failed:', (err as Error).message);
      set({loaded: true});
    }
  },

  addOrder: order => {
    const orders = [order, ...get().orders.filter(o => o.id !== order.id)];
    set({orders});
    persist(orders);
  },

  dismissOrder: id => {
    const orders = get().orders.map(o =>
      o.id === id ? {...o, dismissedAt: Date.now()} : o,
    );
    set({orders});
    persist(orders);
  },

  removeOrder: id => {
    const orders = get().orders.filter(o => o.id !== id);
    set({orders});
    persist(orders);
  },

  checkOrders: async keyId => {
    if (get().checking) return;
    const now = Date.now();
    const open = get().orders.filter(
      o => o.keyId === keyId && isOpen(o) && now - o.createdAt < SWAP_TRACK_MAX_MS,
    );
    if (open.length === 0) return;

    set({checking: true});
    try {
      // One history fetch per (coin, address), shared across orders.
      const cache = new Map<string, Promise<Transaction[] | null>>();
      const history = (coin: CoinType, address: string) => {
        const k = `${coin}:${address}`;
        if (!cache.has(k)) {
          cache.set(
            k,
            getProvider(coin)
              .getTransactionHistory(address)
              .catch(() => null),
          );
        }
        return cache.get(k)!;
      };

      const claimed = new Set(
        get().orders.map(o => o.payoutTxid).filter((t): t is string => !!t),
      );
      const updates = new Map<string, Partial<SwapOrder>>();

      // Oldest first, so an earlier order claims a payout before a later one.
      for (const o of [...open].sort((a, b) => a.createdAt - b.createdAt)) {
        const patch: Partial<SwapOrder> = {lastCheckedAt: Date.now()};

        const sendTxs = await history(o.sendCoin, o.sendAddress);
        const dep = sendTxs?.find(t => t.txid === o.id);
        if (dep) {
          patch.depositSeen = true;
          patch.depositConfirms = dep.confirmations;
        }

        const recvTxs = await history(o.receiveCoin, o.receiveAddress);
        if (recvTxs) {
          const payout = findPayout(o, recvTxs, claimed);
          if (payout) {
            claimed.add(payout.txid);
            patch.payoutTxid = payout.txid;
            patch.payoutRaw = payout.amount;
            patch.completedAt = Date.now();
            // A payout implies the deposit landed even if its history lags.
            patch.depositSeen = true;
          }
        }
        updates.set(o.id, patch);
      }

      const orders = get().orders.map(o =>
        updates.has(o.id) ? {...o, ...updates.get(o.id)} : o,
      );
      set({orders});
      persist(orders);
    } finally {
      set({checking: false});
    }
  },
}));
