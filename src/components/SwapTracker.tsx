import {useEffect} from 'react';
import {useAccountStore} from '../store/account-store';
import {isOpen, useSwapStore} from '../store/swap-store';

const POLL_MS = 45 * 1000;

/** Loads saved swaps and polls the chain for open ones while logged in. */
export function SwapTracker() {
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const loaded = useSwapStore(s => s.loaded);
  const loadOrders = useSwapStore(s => s.loadOrders);
  const checkOrders = useSwapStore(s => s.checkOrders);
  const hasOpen = useSwapStore(s =>
    s.orders.some(o => o.keyId === activeKeyId && isOpen(o)),
  );

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    if (!loaded || !activeKeyId || !hasOpen) return;
    checkOrders(activeKeyId);
    const timer = window.setInterval(() => checkOrders(activeKeyId), POLL_MS);
    return () => window.clearInterval(timer);
  }, [loaded, activeKeyId, hasOpen, checkOrders]);

  return null;
}
