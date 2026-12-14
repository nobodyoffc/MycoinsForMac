import {useEffect, useRef, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {Avatar} from '../components/Avatar';
import {formatAddress} from '../utils/format';
import {useT} from '../i18n';
import {appAlert} from '../components/AppDialog';

const HOLD_MS = 3000;

export function KeyListScreen() {
  const t = useT();
  const navigate = useNavigate();
  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const setActiveKey = useAccountStore(s => s.setActiveKey);
  const removeKey = useAccountStore(s => s.removeKey);
  const currentAccount = useAccountStore(s => s.currentAccount);
  const initializeForKey = useWalletStore(s => s.initializeForKey);
  const clearWallet = useWalletStore(s => s.clearWallet);

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [holdProgress, setHoldProgress] = useState(0);
  const holdTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const cancelHold = () => {
    if (holdTimer.current) {
      clearInterval(holdTimer.current);
      holdTimer.current = null;
    }
    setHoldProgress(0);
  };

  useEffect(() => cancelHold, []);

  const handleSelectKey = (fchAddress: string) => {
    setActiveKey(fchAddress);
    const key = keys.find(k => k.id === fchAddress);
    if (key) initializeForKey(key.addresses);
    navigate('/dashboard');
  };

  const startHold = () => {
    if (!deleteTarget) return;
    setHoldProgress(0);
    const startTime = Date.now();
    holdTimer.current = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(elapsed / HOLD_MS, 1);
      setHoldProgress(progress);
      if (progress >= 1) {
        cancelHold();
        doRemoveKey();
      }
    }, 50);
  };

  const doRemoveKey = async () => {
    if (!deleteTarget) return;
    const isLast = keys.length === 1;
    try {
      if (isLast) clearWallet();
      await removeKey(deleteTarget);
      setDeleteTarget(null);
    } catch (err) {
      appAlert((err as Error).message);
    }
  };

  const isLastKey = keys.length === 1;

  return (
    <div>
      <div style={{marginBottom: 'var(--space-lg)'}}>
        <h1 className="page-title" style={{marginBottom: 'var(--space-xs)'}}>
          {t('keyList.title')}
        </h1>
        {currentAccount && (
          <div
            className="mono"
            style={{
              fontSize: 'var(--font-sm)',
              color: 'var(--color-text-secondary)',
            }}>
            {t('keyList.account', {id: currentAccount.id})}
          </div>
        )}
      </div>

      {keys.length === 0 ? (
        <div className="empty-state">
          <div style={{fontSize: 'var(--font-lg)'}}>{t('keyList.emptyTitle')}</div>
          <div style={{marginTop: 'var(--space-xs)'}}>{t('keyList.emptySubtitle')}</div>
        </div>
      ) : (
        keys.map(item => {
          const isActive = item.id === activeKeyId;
          return (
            <div
              key={item.id}
              className={`key-card${isActive ? ' active' : ''}`}
              onClick={() => handleSelectKey(item.id)}>
              <div className="key-header">
                <div className="key-header-right">
                  {isActive && <span className="active-badge">{t('keyList.active')}</span>}
                  <span className="key-label">
                    {item.isWatchOnly ? t('keyList.watchOnly') : t('keyList.fullAccess')}
                  </span>
                  {!item.isWatchOnly && (
                    <span
                      className={`backup-badge${
                        item.backedUp ? ' done' : ' pending'
                      }`}>
                      {item.backedUp ? t('backup.badgeBackedUp') : t('backup.badgeNotBackedUp')}
                    </span>
                  )}
                </div>
                <button
                  className="delete-btn"
                  title={t('keyList.removeKeyTooltip')}
                  onClick={e => {
                    e.stopPropagation();
                    setDeleteTarget(item.id);
                  }}>
                  ✕
                </button>
              </div>
              <div className="key-body">
                <Avatar address={item.id} size={48} />
                <div className="key-info">
                  <div className="fch">{item.id}</div>
                  <div className="sub">BTC: {formatAddress(item.addresses.BTC)}</div>
                  <div className="sub">ETH: {formatAddress(item.addresses.ETH)}</div>
                </div>
              </div>
            </div>
          );
        })
      )}

      <button
        className="btn"
        style={{width: '100%', padding: '10px 16px', marginTop: 'var(--space-md)'}}
        onClick={() => navigate('/keys/add')}>
        {t('keyList.addKey')}
      </button>

      {deleteTarget && (
        <div
          className="modal-backdrop"
          onClick={() => {
            cancelHold();
            setDeleteTarget(null);
          }}>
          <div className="modal-panel" onClick={e => e.stopPropagation()}>
            <h2>{t('keyList.removeTitle')}</h2>
            <div className="addr">{deleteTarget}</div>
            {isLastKey && (
              <div className="warn-text">
                {t('keyList.lastKeyWarning')}
              </div>
            )}
            <div className="hint-text">
              {t('keyList.holdHint')}
            </div>
            <button
              className="hold-btn"
              onMouseDown={startHold}
              onMouseUp={cancelHold}
              onMouseLeave={cancelHold}
              onTouchStart={startHold}
              onTouchEnd={cancelHold}>
              <div
                className="hold-fill"
                style={{width: `${holdProgress * 100}%`}}
              />
              <span className="hold-label">
                {holdProgress >= 1
                  ? t('keyList.removing')
                  : holdProgress > 0
                  ? t('keyList.holdCountdown', {
                      seconds: Math.ceil(HOLD_MS / 1000 - holdProgress * (HOLD_MS / 1000)),
                    })
                  : t('keyList.holdToRemove')}
              </span>
            </button>
            <button
              className="btn-ghost"
              style={{width: '100%'}}
              onClick={() => {
                cancelHold();
                setDeleteTarget(null);
              }}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
