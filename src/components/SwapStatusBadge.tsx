import type {SwapStatus} from '../store/swap-store';

const LABELS: Record<SwapStatus, string> = {
  broadcast: 'Submitted',
  processing: 'Processing',
  stale: 'No payout yet',
  completed: 'Completed',
  closed: 'Closed',
};

export function SwapStatusBadge({status}: {status: SwapStatus}) {
  return <span className={`swap-status ${status}`}>{LABELS[status]}</span>;
}
