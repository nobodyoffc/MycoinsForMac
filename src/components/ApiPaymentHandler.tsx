import {useEffect, useState} from 'react';
import {
  setOnApiBalanceOut,
  ApiBalanceOutEvent,
} from '../api/providers/common-api';
import {getFCHCommonApi} from '../api/api-registry';
import {buildFchTransaction} from '../coins/fch/tx-builder';
import {useAccountStore} from '../store/account-store';
import {TxInput} from '../coins/utxo-common';
import {COINS} from '../coins/registry';
import {CoinType} from '../coins/types';
import {UTXO} from '../coins/types';
import {useT} from '../i18n';
import {appAlert} from './AppDialog';

export function ApiPaymentHandler() {
  const t = useT();
  const [event, setEvent] = useState<ApiBalanceOutEvent | null>(null);
  const [loading, setLoading] = useState(false);
  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);

  // Cashes for the top-up. The server's 1004 reply carries none, so fetch them
  // through the free cashValid endpoint, which works even when credit is
  // exhausted; the server picks enough to cover minPayment.
  const [fetchedUtxos, setFetchedUtxos] = useState<UTXO[] | null>(null);

  useEffect(() => {
    setOnApiBalanceOut(ev => setEvent(ev));
    return () => setOnApiBalanceOut(null);
  }, []);

  const activeKey = keys.find(k => k.id === activeKeyId);
  const activeFid = activeKey?.id;

  useEffect(() => {
    setFetchedUtxos(null);
    if (!event || (event.utxos && event.utxos.length > 0) || !activeFid) return;
    let cancelled = false;
    getFCHCommonApi()
      .fetchValidCashesFree(activeFid, event.minPayment)
      .then(list => {
        if (!cancelled) setFetchedUtxos(list);
      })
      .catch(() => {
        if (!cancelled) setFetchedUtxos([]);
      });
    return () => {
      cancelled = true;
    };
  }, [event, activeFid]);

  if (!event) return null;

  const utxos = event.utxos && event.utxos.length > 0 ? event.utxos : fetchedUtxos;
  const hasUtxos = !!utxos && utxos.length > 0;
  const canAutoPay = hasUtxos && !!activeKey?.privateKey;

  const handleAutoPay = async () => {
    if (!activeKey?.privateKey || !utxos) return;
    setLoading(true);
    try {
      const config = COINS[CoinType.FCH];
      const parts = event.minPayment.split('.');
      const intPart = parts[0] || '0';
      let fracPart = parts[1] || '';
      fracPart = fracPart.padEnd(config.decimals, '0').slice(0, config.decimals);
      const amountSats = parseInt(intPart + fracPart, 10);

      const txInputs: TxInput[] = utxos.map(u => ({
        txid: u.txid,
        vout: u.vout,
        value: u.value,
        scriptPubKey: u.scriptPubKey,
      }));

      const result = buildFchTransaction({
        utxos: txInputs,
        recipients: [{address: event.dealer, value: amountSats}],
        changeAddress: activeKey.id,
        feeRate: 1,
        privateKey: activeKey.privateKey,
      });

      const commonApi = getFCHCommonApi();
      const resp = await fetch(
        `${commonApi.getBaseUrl()}/mycoins/v1/broadcastTx?rawTx=${result.rawHex}`,
      );
      const json = await resp.json();

      if (json.code === 0) {
        void appAlert(
          `${t('components.apiPayment.paymentSentTitle')}\n\n${t('components.apiPayment.paymentSentMessage', {
            amount: event.minPayment,
            dealer: event.dealer,
            txid: json.data || result.txid,
          })}`,
        );
      } else {
        void appAlert(`${t('components.apiPayment.paymentFailedTitle')}: ${json.message || t('components.apiPayment.unknownError')}`);
      }
    } catch (err) {
      void appAlert(`${t('components.apiPayment.paymentFailedTitle')}: ${(err as Error).message}`);
    } finally {
      setLoading(false);
      setEvent(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => setEvent(null)}>
      <div className="modal-panel" onClick={e => e.stopPropagation()}>
        <h2 style={{color: 'var(--color-error)'}}>{t('components.apiPayment.title')}</h2>
        <p style={{lineHeight: 1.5}}>
          {t('components.apiPayment.desc', {amount: event.minPayment})}
        </p>

        <div
          style={{
            background: 'var(--color-background)',
            border: '1px solid var(--color-border)',
            borderRadius: 8,
            padding: 'var(--space-md)',
            marginBottom: 'var(--space-sm)',
          }}>
          <div
            style={{
              fontSize: 'var(--font-xs)',
              color: 'var(--color-text-secondary)',
              marginBottom: 'var(--space-xs)',
            }}>
            {t('components.apiPayment.dealerAddress')}
          </div>
          <div
            className="mono"
            style={{fontSize: 'var(--font-sm)', wordBreak: 'break-all'}}>
            {event.dealer}
          </div>
        </div>

        <div
          style={{
            background: 'var(--color-background)',
            border: '1px solid var(--color-border)',
            borderRadius: 8,
            padding: 'var(--space-md)',
            marginBottom: 'var(--space-md)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}>
          <span style={{color: 'var(--color-text-secondary)'}}>
            {t('components.apiPayment.minimumPayment')}
          </span>
          <span
            style={{
              fontSize: 'var(--font-lg)',
              fontWeight: 700,
              color: 'var(--color-primary)',
            }}>
            {event.minPayment} FCH
          </span>
        </div>

        {canAutoPay ? (
          <>
            <p
              style={{
                color: 'var(--color-success)',
                fontSize: 'var(--font-sm)',
                marginBottom: 'var(--space-md)',
              }}>
              {t('components.apiPayment.autoPayHintMac')}
            </p>
            <button
              className="btn"
              style={{width: '100%', marginBottom: 'var(--space-sm)'}}
              onClick={handleAutoPay}
              disabled={loading}>
              {loading ? t('components.apiPayment.paying') : t('components.apiPayment.payNow', {amount: event.minPayment})}
            </button>
          </>
        ) : (
          <p
            style={{
              color: 'var(--color-text-secondary)',
              fontSize: 'var(--font-sm)',
              marginBottom: 'var(--space-md)',
              lineHeight: 1.5,
            }}>
            {t('components.apiPayment.manualHintPrefix')}
            <b>{event.minPayment} FCH</b>
            {t('components.apiPayment.manualHintMiddle')}
            <span
              className="mono"
              style={{fontSize: 'var(--font-xs)', fontWeight: 700}}>
              {event.dealer}
            </span>
            {t('components.apiPayment.manualHintSuffix')}
          </p>
        )}

        <button
          className="btn-ghost"
          style={{width: '100%'}}
          onClick={() => setEvent(null)}>
          {t('components.apiPayment.dismiss')}
        </button>
      </div>
    </div>
  );
}
