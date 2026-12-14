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
import {useT, useLocaleTag, type TFunc} from '../i18n';

function CopyRow({label, value}: {label: string; value: string}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="swap-step-row">
      <span className="fee-label">{label}</span>
      <span
        className="mono copy-target"
        title={t('swapOrder.clickToCopy')}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}>
        {copied ? t('swapOrder.copied') : formatAddress(value, 10, 8)}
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

function depositText(t: TFunc, o: SwapOrder): string {
  if (!o.depositSeen) return t('swapOrder.depositPending');
  if (o.depositConfirms > 0) {
    return t('swapOrder.depositConfirms', {n: o.depositConfirms, needed: o.confirmsNeeded});
  }
  return t('swapOrder.depositOnChain');
}

export function SwapOrderScreen() {
  const t = useT();
  const localeTag = useLocaleTag();
  const {txid} = useParams();
  const navigate = useNavigate();
  const order = useSwapStore(s => s.orders.find(o => o.id === txid));
  const loaded = useSwapStore(s => s.loaded);
  const checking = useSwapStore(s => s.checking);
  const checkOrders = useSwapStore(s => s.checkOrders);
  const dismissOrder = useSwapStore(s => s.dismissOrder);
  const removeOrder = useSwapStore(s => s.removeOrder);
  const rejectPayout = useSwapStore(s => s.rejectPayout);

  if (!loaded) return <div className="empty-state">{t('common.loading')}</div>;
  if (!order) return <Navigate to="/swaps" replace />;

  const status = swapStatus(order);
  const sendTick = order.sendCoin;
  const recvTick = order.receiveCoin;
  const depositDone = order.depositSeen;
  const payoutDone = status === 'completed';
  // Received vs estimated, in percent (negative = less than estimated).
  const expectedNum = Number(order.expectedRaw);
  const diffPct =
    payoutDone && expectedNum > 0
      ? ((Number(order.payoutRaw || 0) - expectedNum) / expectedNum) * 100
      : 0;

  return (
    <div>
      <div className="swap-hero">
        <h1>
          {sendTick} → {recvTick}
        </h1>
        <div className="sub">
          {order.serviceName || formatAddress(order.serviceId, 6, 4)} ·{' '}
          {new Date(order.createdAt).toLocaleString(localeTag)}
        </div>
        <div style={{marginTop: 'var(--space-sm)'}}>
          <SwapStatusBadge status={status} />
        </div>
      </div>

      <div className={`swap-step${depositDone ? ' done' : ' active'}`}>
        <div className="swap-step-head">
          <span className="swap-step-dot">{depositDone ? '✓' : '1'}</span>
          <span>{t('swapOrder.depositStep')}</span>
        </div>
        <Row
          label={t('swapOrder.sent')}
          value={`${formatCoinBalance(order.sendAmountRaw, order.sendCoin)} ${sendTick}`}
        />
        <Row label={t('swapOrder.statusLabel')} value={depositText(t, order)} />
        <CopyRow label={t('swapOrder.txid')} value={order.id} />
        <CopyRow label={t('swapOrder.poolAddress')} value={order.poolAddress} />
      </div>

      <div
        className={`swap-step${payoutDone ? ' done' : depositDone ? ' active' : ''}`}>
        <div className="swap-step-head">
          <span className="swap-step-dot">{payoutDone ? '✓' : '2'}</span>
          <span>{t('swapOrder.payoutStep')}</span>
        </div>
        {payoutDone ? (
          <>
            <Row
              label={t('swapOrder.received')}
              value={`${formatCoinBalance(order.payoutRaw || '0', order.receiveCoin)} ${recvTick}`}
            />
            <Row
              label={t('swapOrder.expected')}
              value={`~${formatCoinBalance(order.expectedRaw, order.receiveCoin)} ${recvTick}`}
            />
            <CopyRow label={t('swapOrder.txid')} value={order.payoutTxid!} />
          </>
        ) : (
          <>
            <Row
              label={t('swapOrder.expected')}
              value={`~${formatCoinBalance(order.expectedRaw, order.receiveCoin)} ${recvTick}`}
            />
            <Row
              label={t('swapOrder.statusLabel')}
              value={
                depositDone ? t('swapOrder.payoutWaiting') : t('swapOrder.payoutWaitsDeposit')
              }
            />
          </>
        )}
        <CopyRow label={t('swapOrder.yourAddress')} value={order.receiveAddress} />
      </div>

      {status === 'stale' && (
        <div className="swap-notice">
          {t('swapOrder.staleNotice', {hours: Math.round(SWAP_STALE_MS / 3600000)})}
          <CopyRow label={t('swapOrder.service')} value={order.serviceId} />
          <CopyRow label={t('swapOrder.dealer')} value={order.dealer} />
        </div>
      )}

      {payoutDone && Math.abs(diffPct) >= 5 && (
        <div className="swap-notice">
          {t(diffPct < 0 ? 'swapOrder.diffLess' : 'swapOrder.diffMore', {
            pct: Math.abs(diffPct).toFixed(1),
          })}
        </div>
      )}

      {payoutDone && order.payoutLoose && (
        <div className="swap-notice">
          {t('swapOrder.looseNotice', {tick: recvTick})}
          <button
            className="btn-ghost"
            style={{width: '100%', marginTop: 'var(--space-sm)'}}
            onClick={() => rejectPayout(order.id)}>
            {t('swapOrder.notThisPayout')}
          </button>
        </div>
      )}

      {payoutDone && !order.payoutLoose && (
        <div className="swap-hint">
          {t('swapOrder.matchHint', {tick: recvTick})}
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
              {checking ? t('swapOrder.checking') : t('swapOrder.checkNow')}
            </button>
            <button
              className="btn-ghost"
              style={{flex: 1}}
              onClick={() => dismissOrder(order.id)}>
              {t('swapOrder.stopTracking')}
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
            {t('swapOrder.remove')}
          </button>
        )}
      </div>
    </div>
  );
}
