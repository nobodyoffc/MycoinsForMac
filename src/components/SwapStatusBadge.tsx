import type {SwapStatus} from '../store/swap-store';
import {useT} from '../i18n';

export function SwapStatusBadge({status}: {status: SwapStatus}) {
  const t = useT();
  return <span className={`swap-status ${status}`}>{t(`swapOrder.status.${status}`)}</span>;
}
