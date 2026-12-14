import {useEffect} from 'react';
import {useNavigate} from 'react-router-dom';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {CoinBalanceCard} from '../components/CoinBalanceCard';
import {CoinType} from '../coins/types';
import {useT} from '../i18n';
import {FchApiNotice} from '../components/FchApiNotice';

const COIN_ORDER: CoinType[] = [
  CoinType.BTC,
  CoinType.ETH,
  CoinType.BCH,
  CoinType.FCH,
  CoinType.DOGE,
  CoinType.USDT,
  CoinType.USDC,
];

export function DashboardScreen() {
  const t = useT();
  const navigate = useNavigate();
  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const balances = useWalletStore(s => s.balances);
  const isLoading = useWalletStore(s => s.isLoading);
  const initializeForKey = useWalletStore(s => s.initializeForKey);
  const refreshBalances = useWalletStore(s => s.refreshBalances);
  const getDisplayBalanceText = useWalletStore(s => s.getDisplayBalanceText);
  // Subscribed so the rows re-render when a pending send is added or cleared.
  useWalletStore(s => s.pendingTxs);

  const activeKey = keys.find(k => k.id === activeKeyId);

  useEffect(() => {
    if (!activeKey) return;
    initializeForKey(activeKey.addresses);
    const timer = setTimeout(() => refreshBalances(), 100);
    return () => clearTimeout(timer);
  }, [activeKeyId, activeKey, initializeForKey, refreshBalances]);

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 'var(--space-md)',
        }}>
        <h1 className="page-title" style={{margin: 0}}>
          {t('dashboard.title')}
        </h1>
        <button
          className="btn-secondary"
          style={{borderRadius: 6, padding: '6px 12px'}}
          onClick={() => refreshBalances()}
          disabled={isLoading}>
          {isLoading ? t('dashboard.refreshing') : t('dashboard.refresh')}
        </button>
      </div>
      <FchApiNotice />

      {COIN_ORDER.map(coin => {
        const b = balances[coin];
        return (
          <CoinBalanceCard
            key={coin}
            coin={coin}
            balance={getDisplayBalanceText(coin)}
            address={b.address}
            onClick={() => navigate(`/coins/${coin}`)}
          />
        );
      })}
    </div>
  );
}
