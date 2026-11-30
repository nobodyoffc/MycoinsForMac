import {useState} from 'react';
import {Navigate, useNavigate, useParams} from 'react-router-dom';
import {CoinType} from '../coins/types';
import {COINS} from '../coins/registry';
import {sendTransaction} from '../coins/send-service';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {verifyPassword} from '../account/account';
import {formatCoinBalance, coinColor} from '../utils/format';
import {parseCoin} from '../utils/coin-param';
import {parsePaymentTarget} from '../utils/scan-parse';
import {ScanField} from '../components/ScanField';
import {useT} from '../i18n';

export function SendScreen() {
  const t = useT();
  const navigate = useNavigate();
  const {coin: coinParam} = useParams();
  const coin = parseCoin(coinParam);

  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const currentAccount = useAccountStore(s => s.currentAccount);
  const balances = useWalletStore(s => s.balances);
  const addPendingTx = useWalletStore(s => s.addPendingTx);

  const activeKey = keys.find(k => k.id === activeKeyId);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [password, setPassword] = useState('');
  const [modalError, setModalError] = useState('');
  const [sendResult, setSendResult] = useState<{
    success: boolean;
    message: string;
    txid?: string;
  } | null>(null);

  if (!coin || !balances[coin]) {
    return <Navigate to="/dashboard" replace />;
  }

  const config = COINS[coin];
  const color = coinColor(coin);
  const balance = balances[coin];

  // FCH OP_RETURN allows 1..4092 bytes. The limit is in UTF-8 bytes, not
  // characters, so multibyte text (e.g. CJK) counts more than one byte each.
  // Reject input that would exceed it rather than truncating mid-character.
  const setMemoWithinLimit = (next: string) => {
    if (new TextEncoder().encode(next).length <= 4092) setMemo(next);
  };

  const handleScanRecipient = (text: string) => {
    const parsed = parsePaymentTarget(text);
    setRecipient(parsed.address);
    if (parsed.amount) setAmount(parsed.amount);
    if (parsed.memo && coin === CoinType.FCH) setMemoWithinLimit(parsed.memo);
    setError('');
  };

  const handleScanMemo = (text: string) => setMemoWithinLimit(text);

  const openPasswordModal = () => {
    setError('');
    if (!recipient.trim()) {
      setError(t('send.enterRecipient'));
      return;
    }
    if (!amount.trim() || parseFloat(amount) <= 0) {
      setError(t('send.enterValidAmount'));
      return;
    }
    if (activeKey?.isWatchOnly) {
      setError(t('send.watchOnly'));
      return;
    }
    setPassword('');
    setModalError('');
    setShowPasswordModal(true);
  };

  const handleConfirmSend = async () => {
    if (!password.trim()) {
      setModalError(t('send.enterPassword'));
      return;
    }
    if (!currentAccount || !verifyPassword(password, currentAccount.id)) {
      setModalError(t('send.incorrectPassword'));
      return;
    }
    setShowPasswordModal(false);
    setLoading(true);

    try {
      const amountStr = amount.trim();
      const result = await sendTransaction({
        coin,
        fromAddress: balance.address,
        toAddress: recipient.trim(),
        amount: amountStr,
        privateKey: activeKey!.privateKey!,
        opReturn: coin === CoinType.FCH ? memo.trim() || undefined : undefined,
      });

      const decimals = config.decimals;
      const parts = amountStr.split('.');
      const intPart = parts[0] || '0';
      let fracPart = parts[1] || '';
      fracPart = fracPart.padEnd(decimals, '0').slice(0, decimals);
      const rawAmount = intPart + fracPart;

      addPendingTx({
        txid: result.txid,
        coin,
        fromAddress: balance.address,
        toAddress: recipient.trim(),
        amount: rawAmount,
        fee: '0',
        timestamp: Date.now(),
        balanceAtSend: balance.status === 'ok' ? balance.balanceRaw : undefined,
      });

      setSendResult({
        success: true,
        message: t('send.broadcastOk'),
        txid: result.txid,
      });
    } catch (err) {
      // Surface the reason/result returned by the server (or provider) in a
      // dedicated window so the user can read why the broadcast failed.
      setSendResult({
        success: false,
        message: (err as Error).message || t('send.unknownError'),
      });
    } finally {
      setLoading(false);
      setPassword('');
    }
  };

  return (
    <div>
      <div className="coin-hero" style={{background: color + '15'}}>
        <div className="coin-hero-name" style={{fontWeight: 700}}>
          {t('send.sendCoin', {name: config.name})}
        </div>
        <div
          style={{
            color: 'var(--color-text-secondary)',
            marginTop: 'var(--space-xs)',
          }}>
          {t('send.available', {
            balance: formatCoinBalance(balance.balanceRaw, coin),
            ticker: config.ticker,
          })}
        </div>
      </div>

      <div className="form-group">
        <label htmlFor="to">{t('send.recipientAddress')}</label>
        <ScanField
          variant="inline"
          title={t('send.scanAddressTitle', {ticker: config.ticker})}
          hint={t('send.scanAddressHint')}
          onScan={handleScanRecipient}>
          <input
            id="to"
            className="mono"
            value={recipient}
            onChange={e => setRecipient(e.target.value)}
            placeholder={t('send.enterAddress', {ticker: config.ticker})}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </ScanField>
      </div>

      <div className="form-group">
        <label htmlFor="amt">{t('send.amountLabel', {ticker: config.ticker})}</label>
        <input
          id="amt"
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={e => setAmount(e.target.value)}
          placeholder="0.00"
        />
      </div>

      {coin === CoinType.FCH && (
        <div className="form-group">
          <label htmlFor="memo">{t('send.memoLabel')}</label>
          <ScanField
            variant="corner"
            title={t('send.scanMemoTitle')}
            hint={t('send.scanMemoHint')}
            onScan={handleScanMemo}>
            <textarea
              id="memo"
              rows={3}
              value={memo}
              onChange={e => setMemoWithinLimit(e.target.value)}
              placeholder={t('send.memoPlaceholder')}
            />
          </ScanField>
          <small style={{color: 'var(--text-secondary)'}}>
            {t('send.memoBytes', {n: new TextEncoder().encode(memo).length})}
          </small>
        </div>
      )}

      {config.model === 'utxo' && (
        <div className="card" style={{marginBottom: 'var(--space-lg)'}}>
          <div
            style={{
              fontSize: 'var(--font-sm)',
              color: 'var(--color-text-secondary)',
              marginBottom: 'var(--space-xs)',
            }}>
            {t('send.feeRate')}
          </div>
          <div>{t('send.feeAuto')}</div>
        </div>
      )}

      {error && (
        <div
          style={{
            color: 'var(--color-error)',
            marginBottom: 'var(--space-md)',
          }}>
          {error}
        </div>
      )}

      <button
        className="btn"
        style={{background: color, width: '100%', padding: '10px 16px'}}
        onClick={openPasswordModal}
        disabled={loading}>
        {loading ? t('send.sending') : t('send.sendTicker', {ticker: config.ticker})}
      </button>

      {showPasswordModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowPasswordModal(false)}>
          <div className="modal-panel" onClick={e => e.stopPropagation()}>
            <h2>{t('send.confirmPassword')}</h2>
            <div className="desc">
              {t('send.sendTo', {amount, ticker: config.ticker})}
            </div>
            <div className="addr">{recipient}</div>
            <input
              type="password"
              autoFocus
              value={password}
              onChange={e => setPassword(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleConfirmSend()}
              placeholder={t('send.passwordPlaceholder')}
              style={{
                width: '100%',
                padding: '10px 12px',
                fontSize: 'var(--font-md)',
                border: '1px solid var(--color-border)',
                borderRadius: 8,
                outline: 'none',
                marginBottom: 'var(--space-md)',
              }}
            />
            {modalError && (
              <div
                style={{
                  color: 'var(--color-error)',
                  marginBottom: 'var(--space-sm)',
                }}>
                {modalError}
              </div>
            )}
            <button
              className="btn"
              style={{
                background: color,
                width: '100%',
                marginBottom: 'var(--space-sm)',
              }}
              onClick={handleConfirmSend}>
              {t('send.confirmSend')}
            </button>
            <button
              className="btn-ghost"
              style={{width: '100%', color: 'var(--color-primary)'}}
              onClick={() => {
                setShowPasswordModal(false);
                setPassword('');
              }}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {sendResult && (
        <div
          className="modal-backdrop"
          onClick={() => {
            const wasSuccess = sendResult.success;
            setSendResult(null);
            if (wasSuccess) navigate(`/coins/${coin}`);
          }}>
          <div className="modal-panel" onClick={e => e.stopPropagation()}>
            <h2
              style={{
                color: sendResult.success
                  ? 'var(--color-text)'
                  : 'var(--color-error)',
              }}>
              {sendResult.success ? t('send.transactionSent') : t('send.sendFailed')}
            </h2>
            <div className="desc">{sendResult.message}</div>
            {sendResult.txid && (
              <>
                <div
                  style={{
                    fontSize: 'var(--font-sm)',
                    color: 'var(--color-text-secondary)',
                    marginTop: 'var(--space-sm)',
                  }}>
                  {t('send.txidLabel')}
                </div>
                <div className="addr mono">{sendResult.txid}</div>
              </>
            )}
            <button
              className="btn"
              style={{
                background: sendResult.success ? color : 'var(--color-error)',
                width: '100%',
                marginTop: 'var(--space-md)',
              }}
              onClick={() => {
                const wasSuccess = sendResult.success;
                setSendResult(null);
                if (wasSuccess) navigate(`/coins/${coin}`);
              }}>
              {sendResult.success ? t('common.done') : t('common.close')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
