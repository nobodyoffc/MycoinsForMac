import {useEffect, useState} from 'react';
import {Navigate, useLocation, useNavigate} from 'react-router-dom';
import {CoinType} from '../coins/types';
import {COINS} from '../coins/registry';
import {getProvider} from '../api/api-registry';
import {sendTransaction} from '../coins/send-service';
import {verifyPassword} from '../account/account';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import type {SwapService} from './SwapListScreen';
import {snapshotIncoming, useSwapStore} from '../store/swap-store';
import {SWAP_ACT_SUFFIX, specialSwapAct} from '../utils/swap-act';
import {IMPACT_HIGH, IMPACT_WARN, estimateSwap} from '../utils/swap-math';
import {useT} from '../i18n';
import {btcAddressPair} from '../crypto/address';
import {BtcAddressSwitch, BtcAddressKind} from '../components/BtcAddressSwitch';
import {appAlert, appConfirm} from '../components/AppDialog';

const TICKER_MAP: Record<string, CoinType> = {
  btc: CoinType.BTC,
  bch: CoinType.BCH,
  fch: CoinType.FCH,
  doge: CoinType.DOGE,
  eth: CoinType.ETH,
  usdt: CoinType.USDT,
  usdc: CoinType.USDC,
};

function tickerToCoinType(tick: string): CoinType | null {
  return TICKER_MAP[tick.toLowerCase()] ?? null;
}

function toHuman(raw: number, decimals: number): string {
  if (raw === 0) return '0';
  const str = raw.toString().padStart(decimals + 1, '0');
  const int = str.slice(0, -decimals) || '0';
  const frac = str.slice(-decimals).replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
}

function toRaw(human: string, decimals: number): number {
  const parts = human.split('.');
  const int = parts[0] || '0';
  let frac = parts[1] || '';
  frac = frac.padEnd(decimals, '0').slice(0, decimals);
  return parseInt(int + frac, 10) || 0;
}

export function SwapDetailScreen() {
  const t = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const service = (location.state as {service?: SwapService} | null)?.service;

  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const currentAccount = useAccountStore(s => s.currentAccount);
  const addPendingTx = useWalletStore(s => s.addPendingTx);
  const addSwapOrder = useSwapStore(s => s.addOrder);
  const getDisplayBalance = useWalletStore(s => s.getDisplayBalance);
  const activeKey = keys.find(k => k.id === activeKeyId);
  const btcBalance = useWalletStore(s => s.balances[CoinType.BTC]);

  const [gPoolRaw, setGPoolRaw] = useState(0);
  const [mPoolRaw, setMPoolRaw] = useState(0);
  const [gDecimals, setGDecimals] = useState(8);
  const [mDecimals, setMDecimals] = useState(8);
  const [loadingPool, setLoadingPool] = useState(true);
  const [direction, setDirection] = useState<'buyMoney' | 'buyGoods'>('buyMoney');
  // BTC in a swap uses one of the key's two addresses, classic 1… by default: the
  // swap pays from it (and only from it) and the payout is watched for on it.
  const [btcKind, setBtcKind] = useState<BtcAddressKind>('legacy');
  const [inputAmount, setInputAmount] = useState('');
  const [outputAmount, setOutputAmount] = useState('');
  const [password, setPassword] = useState('');
  const [showConfirm, setShowConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [modalError, setModalError] = useState('');
  const [priceImpact, setPriceImpact] = useState(0);

  useEffect(() => {
    if (service) void fetchPool(service);
  }, [service]);

  /** Reads both pool reserves and returns them. */
  async function fetchPool(svc: SwapService): Promise<{g: number; m: number} | null> {
    const sp = svc.params;
    const gc = tickerToCoinType(sp.gTick);
    const mc = tickerToCoinType(sp.mTick);
    setLoadingPool(true);
    try {
      let g = 0;
      let m = 0;
      if (gc) {
        setGDecimals(COINS[gc].decimals);
        g = Number(await getProvider(gc).getBalance(sp.gAddr));
        setGPoolRaw(g);
      }
      if (mc) {
        setMDecimals(COINS[mc].decimals);
        m = Number(await getProvider(mc).getBalance(sp.mAddr));
        setMPoolRaw(m);
      }
      return {g, m};
    } catch (err) {
      console.warn('[SwapDetail] pool fetch failed:', (err as Error).message);
      return null;
    } finally {
      setLoadingPool(false);
    }
  }

  if (!service) {
    return <Navigate to="/swaps" replace />;
  }

  const p = service.params;
  const gTick = p.gTick.toUpperCase();
  const mTick = p.mTick.toUpperCase();
  const goodsCoin = tickerToCoinType(p.gTick);
  const moneyCoin = tickerToCoinType(p.mTick);
  const swapFeeRate =
    parseFloat(p.swapFee || '0') + parseFloat(p.serviceFee || '0');

  const sendTick = direction === 'buyMoney' ? gTick : mTick;
  const receiveTick = direction === 'buyMoney' ? mTick : gTick;
  const sendCoin = direction === 'buyMoney' ? goodsCoin : moneyCoin;
  const sendAddr = direction === 'buyMoney' ? p.gAddr : p.mAddr;
  const sendDecimals = direction === 'buyMoney' ? gDecimals : mDecimals;
  const receiveCoin = direction === 'buyMoney' ? moneyCoin : goodsCoin;
  const receiveDecimals = direction === 'buyMoney' ? mDecimals : gDecimals;

  const myGoodsRaw = goodsCoin ? Number(getDisplayBalance(goodsCoin)) : 0;
  const myMoneyRaw = moneyCoin ? Number(getDisplayBalance(moneyCoin)) : 0;
  const btcPair = activeKey ? btcAddressPair(activeKey.addresses[CoinType.BTC] || '') : null;
  const swapAddress = (c: CoinType | null | undefined) =>
    !c || !activeKey ? '' : c === CoinType.BTC && btcPair ? btcPair[btcKind] : activeKey.addresses[c];
  const btcPartRaw = btcBalance?.parts?.find(x => x.address === swapAddress(CoinType.BTC))?.balanceRaw;
  const mySendRaw =
    sendCoin === CoinType.BTC && btcPartRaw !== undefined
      ? Number(btcPartRaw)
      : direction === 'buyMoney' ? myGoodsRaw : myMoneyRaw;

  const price =
    gPoolRaw > 0 && mPoolRaw > 0
      ? direction === 'buyMoney'
        ? mPoolRaw / Math.pow(10, mDecimals) / (gPoolRaw / Math.pow(10, gDecimals))
        : gPoolRaw / Math.pow(10, gDecimals) / (mPoolRaw / Math.pow(10, mDecimals))
      : 0;

  // AMM calculation: x*y=k, against the given (or last read) reserves.
  const estimateFor = (input: string, g = gPoolRaw, m = mPoolRaw) => {
    if (!input || !(parseFloat(input) > 0)) return null;
    const deltaIn = toRaw(input, direction === 'buyMoney' ? gDecimals : mDecimals);
    return direction === 'buyMoney'
      ? estimateSwap(g, m, deltaIn, swapFeeRate)
      : estimateSwap(m, g, deltaIn, swapFeeRate);
  };

  const calculate = (input: string) => {
    setInputAmount(input);
    const est = estimateFor(input);
    setOutputAmount(est ? toHuman(est.outRaw, receiveDecimals) : '');
    setPriceImpact(est ? est.priceImpact : 0);
  };

  const impactColor =
    priceImpact >= IMPACT_HIGH
      ? 'var(--color-error)'
      : priceImpact >= IMPACT_WARN
        ? 'var(--color-warning)'
        : undefined;
  const showRisk = !!outputAmount && priceImpact >= IMPACT_WARN;

  const handleSwap = async () => {
    setModalError('');
    if (!inputAmount || parseFloat(inputAmount) <= 0) {
      void appAlert(t('swapDetail.enterAmount'));
      return;
    }
    if (!sendCoin) {
      void appAlert(t('swapDetail.coinNotSupported', {tick: sendTick}));
      return;
    }
    const act = specialSwapAct(inputAmount);
    if (act) {
      void appAlert(
        `${t('swapDetail.specialActTitle')}\n\n${t('swapDetail.specialActMsg', {
          suffix: SWAP_ACT_SUFFIX[act],
          act: t(`swapDetail.specialAct.${act}`),
        })}`,
      );
      return;
    }
    if (activeKey?.isWatchOnly) {
      void appAlert(t('swapDetail.watchOnlyError'));
      return;
    }

    // Re-read the pool: the page may have been open a while.
    const before = estimateFor(inputAmount);
    const fresh = await fetchPool(service);
    const est = fresh ? estimateFor(inputAmount, fresh.g, fresh.m) : before;
    if (!est || est.outRaw <= 0) {
      void appAlert(t('swapDetail.noOutput'));
      return;
    }
    const outHuman = toHuman(est.outRaw, receiveDecimals);
    setOutputAmount(outHuman);
    setPriceImpact(est.priceImpact);

    const reasons: string[] = [];
    if (before && est.outRaw < before.outRaw * 0.99) {
      reasons.push(
        t('swapDetail.riskPoolMoved', {
          was: toHuman(before.outRaw, receiveDecimals),
          now: outHuman,
          tick: receiveTick,
        }),
      );
    }
    if (est.priceImpact >= IMPACT_HIGH) {
      reasons.push(
        t('swapDetail.riskImpact', {pct: (est.priceImpact * 100).toFixed(1)}),
      );
    }
    if (
      reasons.length > 0 &&
      !(await appConfirm(
        `${t('swapDetail.riskTitle')}\n\n${reasons.join('\n\n')}\n\n${t('swapDetail.riskTail')}`,
      ))
    ) {
      return;
    }
    setPassword('');
    setShowConfirm(true);
  };

  const handleConfirmSwap = async () => {
    if (!password.trim()) {
      setModalError(t('swapDetail.enterPassword'));
      return;
    }
    if (!currentAccount || !verifyPassword(password, currentAccount.id)) {
      setModalError(t('swapDetail.incorrectPassword'));
      return;
    }
    if (!sendCoin || !activeKey?.privateKey) return;

    setShowConfirm(false);
    setSending(true);
    try {
      const receiveAddress = swapAddress(receiveCoin);
      const fromAddress = swapAddress(sendCoin);
      // Snapshot incoming txs before broadcasting so a later new one can be
      // recognised as the payout.
      const baselineTxids =
        receiveCoin && receiveAddress
          ? await snapshotIncoming(receiveCoin, receiveAddress)
          : null;
      const result = await sendTransaction({
        coin: sendCoin,
        fromAddress,
        toAddress: sendAddr,
        amount: inputAmount,
        privateKey: activeKey.privateKey,
        spendOnlyFrom: sendCoin === CoinType.BTC,
      });
      const rawAmount = toRaw(inputAmount, sendDecimals);
      const sendBalance = useWalletStore.getState().balances[sendCoin];
      addPendingTx({
        txid: result.txid,
        coin: sendCoin,
        fromAddress,
        toAddress: sendAddr,
        amount: String(rawAmount),
        fee: '0',
        timestamp: Date.now(),
        balanceAtSend:
          sendBalance?.status === 'ok' ? sendBalance.balanceRaw : undefined,
      });
      if (receiveCoin && receiveAddress) {
        addSwapOrder({
          id: result.txid,
          keyId: activeKey.id,
          createdAt: Date.now(),
          serviceId: service.id,
          serviceName: service.stdName,
          dealer: service.dealer,
          gTick,
          mTick,
          sendCoin,
          sendAddress: fromAddress,
          sendAmountRaw: String(rawAmount),
          poolAddress: sendAddr,
          confirmsNeeded:
            parseInt(direction === 'buyMoney' ? p.gConfirm : p.mConfirm, 10) || 1,
          depositSeen: false,
          depositConfirms: 0,
          receiveCoin,
          receiveAddress,
          expectedRaw: String(toRaw(outputAmount || '0', receiveDecimals)),
          receivePoolRaw: String(direction === 'buyMoney' ? mPoolRaw : gPoolRaw),
          priceImpact,
          baselineTxids,
        });
        navigate(`/swaps/orders/${result.txid}`, {replace: true});
      } else {
        void appAlert(
          `${t('swapDetail.swapSubmitted')}\n\n${t('swapDetail.swapSubmittedMsg', {
            inputAmount,
            sendTick,
            outputAmount,
            receiveTick,
            txid: result.txid,
          })}`,
        );
        navigate('/swaps');
      }
    } catch (err) {
      void appAlert(`${t('swapDetail.swapFailed')}: ${(err as Error).message}`);
    } finally {
      setSending(false);
      setPassword('');
    }
  };

  return (
    <div>
      <div className="swap-hero">
        <h1>
          {gTick} ⇄ {mTick}
        </h1>
        <div className="sub">
          {p.goods} / {p.money}
        </div>
      </div>

      <div className="section-title" style={{marginTop: 0}}>{t('swapDetail.poolReserves')}</div>
      {loadingPool ? (
        <div className="empty-state" style={{padding: 'var(--space-md) 0'}}>
          {t('swapDetail.loadingPool')}
        </div>
      ) : (
        <div className="pool-row">
          <div className="pool-item">
            <div className="tick">{gTick}</div>
            <div className="val">{toHuman(gPoolRaw, gDecimals)}</div>
          </div>
          <div className="pool-item">
            <div className="tick">{mTick}</div>
            <div className="val">{toHuman(mPoolRaw, mDecimals)}</div>
          </div>
        </div>
      )}
      {price > 0 && (
        <div className="price-text">
          {t('swapDetail.priceLine', {sendTick, price: price.toFixed(6), receiveTick})}
        </div>
      )}

      <div className="direction-row">
        <button
          className={`pill${direction === 'buyMoney' ? ' active' : ''}`}
          onClick={() => {
            setDirection('buyMoney');
            setInputAmount('');
            setOutputAmount('');
            setPriceImpact(0);
          }}>
          {gTick} → {mTick}
        </button>
        <button
          className={`pill${direction === 'buyGoods' ? ' active' : ''}`}
          onClick={() => {
            setDirection('buyGoods');
            setInputAmount('');
            setOutputAmount('');
            setPriceImpact(0);
          }}>
          {mTick} → {gTick}
        </button>
      </div>

      {(sendCoin === CoinType.BTC || receiveCoin === CoinType.BTC) && btcPair && (
        <div style={{textAlign: 'center', marginBottom: 'var(--space-md)'}}>
          <div style={{fontSize: 'var(--font-sm)', color: 'var(--color-text-secondary)', marginBottom: 'var(--space-xs)'}}>
            {t('swapDetail.btcAddress')}
          </div>
          <BtcAddressSwitch value={btcKind} onChange={setBtcKind} />
          <div className="mono" style={{fontSize: 'var(--font-sm)', color: 'var(--color-text-secondary)'}}>
            {btcPair[btcKind]}
          </div>
        </div>
      )}

      <div className="my-bal-row">
        <div className="my-bal-item">
          <div className="label">{t('swapDetail.myCoin', {tick: gTick})}</div>
          <div className="val">{toHuman(myGoodsRaw, gDecimals)}</div>
        </div>
        <div className="my-bal-item">
          <div className="label">{t('swapDetail.myCoin', {tick: mTick})}</div>
          <div className="val">{toHuman(myMoneyRaw, mDecimals)}</div>
        </div>
      </div>

      <div className="form-group">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 'var(--space-xs)',
          }}>
          <label style={{margin: 0}}>{t('swapDetail.youSend', {tick: sendTick})}</label>
          <button
            className="max-btn"
            onClick={() => calculate(toHuman(mySendRaw, sendDecimals))}>
            {t('swapDetail.max')}
          </button>
        </div>
        <input
          className="amount-input"
          type="text"
          inputMode="decimal"
          value={inputAmount}
          onChange={e => calculate(e.target.value)}
          placeholder="0.00"
        />
      </div>

      <div className="form-group">
        <label>{t('swapDetail.youReceive', {tick: receiveTick})}</label>
        <div className="output-box">{outputAmount || '0'}</div>
      </div>

      {!!outputAmount && (
        <div className="fee-row">
          <span className="fee-label">{t('swapDetail.priceImpact')}</span>
          <span style={{color: impactColor, fontWeight: impactColor ? 600 : undefined}}>
            {priceImpact < 0.0001 ? '<0.01' : (priceImpact * 100).toFixed(2)}%
          </span>
        </div>
      )}
      <div className="fee-row">
        <span className="fee-label">{t('swapDetail.totalFee')}</span>
        <span>{(swapFeeRate * 100).toFixed(1)}%</span>
      </div>
      <div
        className="fee-row"
        style={{marginBottom: 'var(--space-lg)'}}>
        <span className="fee-label">{t('swapDetail.confirmationsNeeded')}</span>
        <span>{direction === 'buyMoney' ? p.gConfirm : p.mConfirm}</span>
      </div>

      {showRisk && (
        <div
          className={`swap-notice${priceImpact >= IMPACT_HIGH ? ' danger' : ''}`}
          style={{marginBottom: 'var(--space-lg)'}}>
          {t('swapDetail.riskNote', {
            confirms: direction === 'buyMoney' ? p.gConfirm : p.mConfirm,
          })}
        </div>
      )}

      <button
        className="btn"
        style={{width: '100%', padding: '10px 16px'}}
        onClick={handleSwap}
        disabled={sending || loadingPool}>
        {sending ? t('send.sending') : t('swapDetail.swapAction', {sendTick, receiveTick})}
      </button>

      {/* Waiting dialog: from the password confirm until the order page opens. */}
      {sending && (
        <div className="modal-backdrop">
          <div className="modal-panel wait-panel">
            <div className="spinner" />
            <h2>{t('swapDetail.submitting')}</h2>
            <div className="desc">
              {t('swapDetail.submittingMsg', {inputAmount, sendTick})}
            </div>
          </div>
        </div>
      )}

      {showConfirm && (
        <div className="modal-backdrop" onClick={() => setShowConfirm(false)}>
          <div className="modal-panel" onClick={e => e.stopPropagation()}>
            <h2>{t('swapDetail.confirmSwap')}</h2>
            <div className="desc">
              {t('swapDetail.confirmDesc', {inputAmount, sendTick, outputAmount, receiveTick})}
            </div>
            <input
              type="password"
              autoFocus
              value={password}
              onChange={e => setPassword(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleConfirmSwap()}
              placeholder={t('swapDetail.enterPasswordPlaceholder')}
              style={{
                width: '100%',
                padding: '10px 12px',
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
              style={{width: '100%', marginBottom: 'var(--space-sm)'}}
              onClick={handleConfirmSwap}>
              {t('common.confirm')}
            </button>
            <button
              className="btn-ghost"
              style={{width: '100%'}}
              onClick={() => {
                setShowConfirm(false);
                setPassword('');
              }}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
