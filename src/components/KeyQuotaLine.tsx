import {useCallback, useEffect, useRef, useState} from 'react';
import {fetchKeyQuota, InvalidKeyError, KeyQuota, NetworkError, QuotaProvider} from '../api/key-quota';
import {getFCHCommonApi} from '../api/api-registry';
import {fchToSatoshis} from '../api/providers/common-api';
import {useWalletStore} from '../store/wallet-store';
import {CoinType} from '../coins/types';
import {formatCoinBalance} from '../utils/format';
import {useT, TFunc} from '../i18n';

/** 1500000 → "1,500,000". */
function group(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function describe(q: KeyQuota, t: TFunc): string {
  const used = group(q.used);
  let text =
    q.limit == null
      ? t('settings.quotaUsedNoLimit', {used})
      : t(
          q.period === 'hour'
            ? 'settings.quotaUsedHour'
            : q.period === 'day'
              ? 'settings.quotaUsedDay'
              : 'settings.quotaUsed',
          {used, limit: group(q.limit)},
        );
  if (q.resetsIn) text += ' · ' + t('settings.quotaResetsIn', {time: q.resetsIn});
  if (q.validUntil) text += ' · ' + t('settings.quotaValidUntil', {date: q.validUntil});
  return text;
}

type Status =
  | {kind: 'loading'}
  | {kind: 'ok'; text: string; warn: boolean}
  | {kind: 'error'; text: string};

function StatusRow({status, onRefresh}: {status: Status; onRefresh: () => void}) {
  const t = useT();
  const text = status.kind === 'loading' ? t('settings.quotaChecking') : status.text;
  const color =
    status.kind === 'error'
      ? 'var(--color-error)'
      : status.kind === 'ok' && status.warn
        ? 'var(--color-warning)'
        : 'var(--color-text-secondary)';
  return (
    <div className="key-quota">
      <span style={{color}}>{text}</span>
      <button
        type="button"
        className="key-quota-refresh"
        onClick={onRefresh}
        disabled={status.kind === 'loading'}
        title={t('settings.quotaRefresh')}
        aria-label={t('settings.quotaRefresh')}>
        ↻
      </button>
    </div>
  );
}

/**
 * How much of a saved API key's quota is used, from the provider itself.
 * Renders nothing without a key: free tiers are limited per IP, not per key.
 */
export function KeyQuotaLine({provider, apiKey, baseUrl}: {provider: QuotaProvider; apiKey?: string; baseUrl: string}) {
  const t = useT();
  const [status, setStatus] = useState<Status>({kind: 'loading'});
  const [nonce, setNonce] = useState(0);
  const key = (apiKey || '').trim();

  useEffect(() => {
    if (!key) return;
    let current = true;
    setStatus({kind: 'loading'});
    fetchKeyQuota(provider, key, baseUrl)
      .then(q => {
        if (!current) return;
        const warn = q.limit != null && q.limit > 0 && q.used >= q.limit * 0.9;
        setStatus({kind: 'ok', text: describe(q, t), warn});
      })
      .catch(err => {
        if (!current) return;
        setStatus({
          kind: 'error',
          text:
            err instanceof InvalidKeyError
              ? t('settings.quotaInvalid')
              : err instanceof NetworkError
                ? t('settings.quotaUnreachable', {host: err.host})
                : t('settings.quotaFailed'),
        });
      });
    return () => {
      current = false;
    };
    // t changes identity every render; the language is picked up on refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, key, baseUrl, nonce]);

  if (!key) return null;
  return <StatusRow status={status} onRefresh={() => setNonce(n => n + 1)} />;
}

/**
 * The FCH APIP credit left. Every charged reply reports the balance, so this
 * shows the last one seen; refresh makes one charged getBalance call.
 * The balance goes negative as free credit is used; the server cuts the
 * account off below -minCredit, so what's left is balance + minCredit.
 */
export function FchCreditLine() {
  const t = useT();
  const fchAddress = useWalletStore(s => s.balances[CoinType.FCH]?.address);
  const [status, setStatus] = useState<Status>({kind: 'loading'});
  const busy = useRef(false);

  const show = useCallback(() => {
    let api;
    try {
      api = getFCHCommonApi();
    } catch {
      setStatus({kind: 'error', text: t('settings.quotaFailed')});
      return;
    }
    if (api.isCreditExhausted()) {
      setStatus({kind: 'error', text: t('settings.fchCreditExhausted')});
      return;
    }
    const balance = api.getLastBalanceSats();
    const limitSats = fchToSatoshis(api.getServiceInfo()?.minCredit || '0');
    if (balance == null) {
      setStatus({kind: 'ok', text: t('settings.fchCreditUnknown'), warn: false});
      return;
    }
    const left = balance + limitSats;
    const fmt = (sats: number) =>
      (sats < 0 ? '-' : '') + formatCoinBalance(String(Math.abs(sats)), CoinType.FCH);
    if (left < 0) {
      setStatus({kind: 'error', text: t('settings.fchCreditExhausted')});
    } else {
      setStatus({
        kind: 'ok',
        text: t('settings.fchCredit', {left: fmt(left), limit: fmt(limitSats)}),
        warn: limitSats > 0 && left <= limitSats / 2,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Settings is a route: it mounts each time it's opened, picking up balances
  // seen elsewhere (e.g. a dashboard refresh).
  useEffect(show, [show]);

  const refresh = async () => {
    if (busy.current || !fchAddress) {
      show();
      return;
    }
    busy.current = true;
    setStatus({kind: 'loading'});
    try {
      await getFCHCommonApi().getBalance(fchAddress);
    } catch {
      // A 1004 (credit used up) still updates what show() reads.
    } finally {
      busy.current = false;
      show();
    }
  };

  return <StatusRow status={status} onRefresh={refresh} />;
}
