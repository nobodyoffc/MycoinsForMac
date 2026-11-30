import {useState} from 'react';
import {Navigate, useNavigate, useParams} from 'react-router-dom';
import {formatAddress, formatCoinBalance} from '../utils/format';
import {
  SWAP_STALE_MS,
  SwapOrder,
  swapStatus,
  useSwapStore,
} from '../store/swap-store';
import {SwapStatusBadge} from '../components/SwapStatusBadge';

function CopyRow({label, value}: {label: string; value: string}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="swap-step-row">
      <span className="fee-label">{label}</span>
      <span
        className="mono copy-target"
        title="Click to copy"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}>
        {copied ? 'Copied' : formatAddress(value, 10, 8)}
      </span>
    </div>
  );
}

function Row({label, value}: {label: string; value: string}) {
  return (
    <div className="swap-step-row">
      <span className="fee-label">{label}</span>
      <span>{value}</span>
    </div>
  );
}

function depositText(o: SwapOrder): string {
  if (!o.depositSeen) return 'Waiting to appear on chain';
  if (o.depositConfirms > 0) {
    return `${o.depositConfirms} / ${o.confirmsNeeded} confirmations`;
  }
  return 'On chain';
}

export function SwapOrderScreen() {
  const {txid} = useParams();
  const navigate = useNavigate();
  const order = useSwapStore(s => s.orders.find(o => o.id === txid));
  const loaded = useSwapStore(s => s.loaded);
  const checking = useSwapStore(s => s.checking);
  const checkOrders = useSwapStore(s => s.checkOrders);
  const dismissOrder = useSwapStore(s => s.dismissOrder);
  const removeOrder = useSwapStore(s => s.removeOrder);

  if (!loaded) return <div className="empty-state">Loading…</div>;
  if (!order) return <Navigate to="/swaps" replace />;

  const status = swapStatus(order);
  const sendTick = order.sendCoin;
  const recvTick = order.receiveCoin;
  const depositDone = order.depositSeen;
  const payoutDone = status === 'completed';

  return (
    <div>
      <div className="swap-hero">
        <h1>
          {sendTick} → {recvTick}
        </h1>
        <div className="sub">
          {order.serviceName || formatAddress(order.serviceId, 6, 4)} ·{' '}
          {new Date(order.createdAt).toLocaleString()}
        </div>
        <div style={{marginTop: 'var(--space-sm)'}}>
          <SwapStatusBadge status={status} />
        </div>
      </div>

      <div className={`swap-step${depositDone ? ' done' : ' active'}`}>
        <div className="swap-step-head">
          <span className="swap-step-dot">{depositDone ? '✓' : '1'}</span>
          <span>Deposit to pool</span>
        </div>
        <Row
          label="Sent"
          value={`${formatCoinBalance(order.sendAmountRaw, order.sendCoin)} ${sendTick}`}
        />
        <Row label="Status" value={depositText(order)} />
        <CopyRow label="TXID" value={order.id} />
        <CopyRow label="Pool address" value={order.poolAddress} />
      </div>

      <div
        className={`swap-step${payoutDone ? ' done' : depositDone ? ' active' : ''}`}>
        <div className="swap-step-head">
          <span className="swap-step-dot">{payoutDone ? '✓' : '2'}</span>
          <span>Payout to you</span>
        </div>
        {payoutDone ? (
          <>
            <Row
              label="Received"
              value={`${formatCoinBalance(order.payoutRaw || '0', order.receiveCoin)} ${recvTick}`}
            />
            <CopyRow label="TXID" value={order.payoutTxid!} />
          </>
        ) : (
          <>
            <Row
              label="Expected"
              value={`~${formatCoinBalance(order.expectedRaw, order.receiveCoin)} ${recvTick}`}
            />
            <Row
              label="Status"
              value={
                depositDone ? 'Waiting for the dealer to pay' : 'Waits for deposit'
              }
            />
          </>
        )}
        <CopyRow label="Your address" value={order.receiveAddress} />
      </div>

      {status === 'stale' && (
        <div className="swap-notice">
          No payout has been detected on chain after{' '}
          {Math.round(SWAP_STALE_MS / 3600000)} hours. The deposit may still be
          processing, or it may have been handled differently by the service.
          Please check your share with the service provider.
          <CopyRow label="Service" value={order.serviceId} />
          <CopyRow label="Dealer" value={order.dealer} />
        </div>
      )}

      {payoutDone && (
        <div className="swap-hint">
          The payout is matched by a new incoming {recvTick} transaction near the
          expected amount. If it doesn't look right, check with the service
          provider.
        </div>
      )}

      <div style={{display: 'flex', gap: 'var(--space-sm)', marginTop: 'var(--space-lg)'}}>
        {status !== 'completed' && status !== 'closed' && (
          <>
            <button
              className="btn"
              style={{flex: 1}}
              disabled={checking}
              onClick={() => checkOrders(order.keyId)}>
              {checking ? 'Checking…' : 'Check now'}
            </button>
            <button
              className="btn-ghost"
              style={{flex: 1}}
              onClick={() => dismissOrder(order.id)}>
              Stop tracking
            </button>
          </>
        )}
        {(status === 'completed' || status === 'closed') && (
          <button
            className="btn-ghost"
            style={{flex: 1}}
            onClick={() => {
              removeOrder(order.id);
              navigate('/swaps', {replace: true});
            }}>
            Remove from list
          </button>
        )}
      </div>
    </div>
  );
}
