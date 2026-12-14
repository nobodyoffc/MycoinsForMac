import {useEffect, useState} from 'react';
import {useNavigate, useParams, Navigate} from 'react-router-dom';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {COINS} from '../coins/registry';
import {formatCoinBalance, coinColor} from '../utils/format';
import {parseCoin} from '../utils/coin-param';
import {useT, useLocaleTag} from '../i18n';
import {CoinType} from '../coins/types';
import {FchApiNotice} from '../components/FchApiNotice';

export function CoinDetailScreen() {
  const t = useT();
  const localeTag = useLocaleTag();
  const navigate = useNavigate();
  const {coin: coinParam} = useParams();
  const coin = parseCoin(coinParam);

  const activeKey = useAccountStore(s => s.keys.find(k => k.id === s.activeKeyId));
  const balance = useWalletStore(s => (coin ? s.balances[coin] : null));
  const fetchTransactions = useWalletStore(s => s.fetchTransactions);
  const refreshBalances = useWalletStore(s => s.refreshBalances);
  const txError = useWalletStore(s => (coin ? s.txErrors[coin] : undefined));
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const getDisplayBalanceText = useWalletStore(s => s.getDisplayBalanceText);
  const getMergedTransactions = useWalletStore(s => s.getMergedTransactions);
  // getMergedTransactions reads store state via get(), so selecting only the
  // function never re-renders this screen. Subscribe to the inputs it reads
  // so the list updates when fetched history or pending txs arrive.
  useWalletStore(s => s.transactions);
  useWalletStore(s => s.pendingTxs);

  useEffect(() => {
    if (coin) fetchTransactions(coin);
  }, [coin, fetchTransactions]);

  if (!coin || !balance) {
    return <Navigate to="/dashboard" replace />;
  }

  // Reload this coin's history and the balances.
  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([fetchTransactions(coin), refreshBalances()]);
    } finally {
      setRefreshing(false);
    }
  };

  const copyError = async () => {
    if (!txError) return;
    await navigator.clipboard.writeText(txError);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const config = COINS[coin];
  const color = coinColor(coin);
  const balanceText = getDisplayBalanceText(coin);
  const txs = getMergedTransactions(coin);

  return (
    <div>
      <div className="coin-hero" style={{background: color + '15'}}>
        <div
          className="coin-hero-icon"
          style={{background: color + '30', color}}>
          {config.ticker}
        </div>
        <div className="coin-hero-name">{config.name}</div>
        <div className="coin-hero-balance">
          {balanceText} {config.ticker}
        </div>
        {coin === CoinType.BTC && balance.parts ? (
          balance.parts.map(part => (
            <div key={part.address} className="coin-hero-address">
              {part.address}: {formatCoinBalance(part.balanceRaw, coin)}
            </div>
          ))
        ) : (
          <div className="coin-hero-address">{balance.address}</div>
        )}
      </div>
      {coin === CoinType.FCH && <FchApiNotice />}

      <div className="coin-actions">
        <button
          className="btn-secondary"
          style={{borderColor: color, color}}
          onClick={() => navigate(`/swaps?tick=${config.ticker}`)}>
          {t('coinDetail.swap')}
        </button>
        <button
          className="btn"
          style={{background: color}}
          onClick={() => navigate(`/coins/${coin}/send`)}>
          {t('coinDetail.send')}
        </button>
        <button
          className="btn-secondary"
          style={{borderColor: color, color}}
          onClick={() => navigate(`/coins/${coin}/receive`)}>
          {t('coinDetail.receive')}
        </button>
      </div>

      <div className="tx-section-header">
        <div className="section-title">{t('coinDetail.transactions')}</div>
        <button
          className="btn-secondary"
          style={{borderRadius: 6, padding: '6px 12px'}}
          onClick={handleRefresh}
          disabled={refreshing}>
          {refreshing ? t('dashboard.refreshing') : t('dashboard.refresh')}
        </button>
      </div>

      {txError && (
        <button type="button" className="tx-error-banner" onClick={copyError}>
          <span className="tx-error-text">{txError}</span>
          <span className="tx-error-hint">
            {copied ? t('common.copied') : t('coinDetail.tapToCopy')}
          </span>
        </button>
      )}

      {txs.length === 0 ? (
        txError ? null : (
          <div className="empty-state">{t('coinDetail.noTransactions')}</div>
        )
      ) : (
        <div className="tx-list">
          {txs.map(tx => {
            const isPending =
              tx.confirmations === 0 && tx.direction === 'out';
            return (
              <div
                key={tx.txid}
                className={`tx-item${isPending ? ' pending' : ''}`}
                onClick={() => navigate(`/coins/${coin}/tx/${tx.txid}`)}>
                <div className="tx-info">
                  <div className="tx-direction">
                    <span>{tx.direction === 'in' ? t('coinDetail.received') : t('coinDetail.sent')}</span>
                    {isPending && (
                      <span className="tx-pending-badge">{t('coinDetail.pending')}</span>
                    )}
                  </div>
                  <div className="tx-id">{tx.txid}</div>
                  {tx.timestamp > 0 && (
                    <div className="tx-time">
                      {new Date(tx.timestamp * 1000).toLocaleDateString(localeTag)}
                    </div>
                  )}
                </div>
                <div className={`tx-amount ${tx.direction}`}>
                  {tx.direction === 'in' ? '+' : '-'}
                  {formatCoinBalance(tx.amount, coin)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
