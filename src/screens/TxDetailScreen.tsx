import {useState} from 'react';
import {Navigate, useParams} from 'react-router-dom';
import {useWalletStore} from '../store/wallet-store';
import {COINS} from '../coins/registry';
import {formatCoinBalance, coinColor} from '../utils/format';
import {parseCoin} from '../utils/coin-param';
import {useT, useLocaleTag} from '../i18n';

function DetailRow({
  label,
  value,
  mono,
  onClick,
}: {
  label: string;
  value: string;
  mono?: boolean;
  onClick?: () => void;
}) {
  return (
    <div className="detail-row">
      <div className="label">{label}</div>
      <div
        className={`value${mono ? ' mono' : ''}${onClick ? ' copy-target' : ''}`}
        onClick={onClick}>
        {value}
      </div>
    </div>
  );
}

export function TxDetailScreen() {
  const t = useT();
  const localeTag = useLocaleTag();
  const {coin: coinParam, txid} = useParams();
  const coin = parseCoin(coinParam);
  const getMergedTransactions = useWalletStore(s => s.getMergedTransactions);
  // getMergedTransactions reads store state via get(), so selecting only the
  // function never re-renders this screen. Subscribe to the inputs it reads
  // so the list updates when fetched history or pending txs arrive.
  useWalletStore(s => s.transactions);
  useWalletStore(s => s.pendingTxs);
  const [copied, setCopied] = useState(false);

  if (!coin || !txid) {
    return <Navigate to="/dashboard" replace />;
  }

  const tx = getMergedTransactions(coin).find(x => x.txid === txid);
  if (!tx) {
    return <Navigate to={`/coins/${coin}`} replace />;
  }

  const config = COINS[coin];
  const color = coinColor(coin);

  const handleCopyTxid = async () => {
    await navigator.clipboard.writeText(tx.txid);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div>
      <div
        className="coin-hero"
        style={{background: color + '15', paddingBlock: 'var(--space-xl)'}}>
        <div
          style={{
            color: 'var(--color-text-secondary)',
            marginBottom: 'var(--space-sm)',
          }}>
          {tx.direction === 'in' ? t('txDetail.received') : t('txDetail.sent')}
        </div>
        <div
          style={{
            fontSize: 'var(--font-xxl)',
            fontWeight: 700,
            color:
              tx.direction === 'in'
                ? 'var(--color-success)'
                : 'var(--color-error)',
          }}>
          {tx.direction === 'in' ? '+' : '-'}
          {formatCoinBalance(tx.amount, coin)} {config.ticker}
        </div>
      </div>

      <DetailRow
        label={copied ? `${t('txDetail.transactionId')} (${t('common.copied')} ✓)` : t('txDetail.transactionId')}
        value={tx.txid}
        mono
        onClick={handleCopyTxid}
      />
      {tx.from && <DetailRow label={t('txDetail.from')} value={tx.from} mono />}
      {tx.to && <DetailRow label={t('txDetail.to')} value={tx.to} mono />}
      {tx.fee && tx.fee !== '0' && (
        <DetailRow
          label={t('txDetail.fee')}
          value={`${formatCoinBalance(tx.fee, coin)} ${config.ticker}`}
        />
      )}
      {tx.confirmations > 0 && (
        <DetailRow
          label={t('txDetail.confirmations')}
          value={String(tx.confirmations)}
        />
      )}
      {tx.timestamp > 0 && (
        <DetailRow
          label={t('txDetail.time')}
          value={new Date(tx.timestamp * 1000).toLocaleString(localeTag)}
        />
      )}
      <DetailRow label={t('txDetail.coin')} value={`${config.name} (${config.ticker})`} />
      <DetailRow
        label={t('txDetail.direction')}
        value={tx.direction === 'in' ? t('txDetail.incoming') : t('txDetail.outgoing')}
      />
    </div>
  );
}
