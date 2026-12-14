import {useEffect, useMemo, useState} from 'react';
import {Navigate, useNavigate, useParams} from 'react-router-dom';
import {CoinType} from '../coins/types';
import {COINS} from '../coins/registry';
import {
  sendTransaction,
  getMinFeeRate,
  DEFAULT_FEE_RATES,
  estimateUtxoFee,
  fetchUtxos,
  broadcastRaw,
  fetchRawTx,
  parseAmountSats,
  amountFromRaw,
  maxUtxoSend,
  maxAccountSend,
  MAX_SEND_INPUTS,
  parseAmountRaw,
  fetchEthTxParams,
} from '../coins/send-service';
import {buildSafeEthRequest, checkSignedEthTx, isWholeSignedEthTx, toChecksumAddress} from '../coins/eth/offline-eth';
import {
  attachPrevTxs,
  buildSafeRequest,
  canSignWithSafe,
  checkSignedTx,
  joinSignedParts,
  qrChunks,
  orderSignedParts,
} from '../coins/offline-sign';
import {addressProblem} from '../coins/address-script';
import {btcAddressPair} from '../crypto/address';
import {SafeSignModal} from '../components/SafeSignModal';
import {PasteSignedModal} from '../components/PasteSignedModal';
import {readClipboardText} from '../utils/clipboard-read';
import {PaymentHighlight} from '../components/PaymentHighlight';
import {QrScannerModal} from '../components/QrScannerModal';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';
import {verifyPassword} from '../account/account';
import {formatCoinBalance, coinColor} from '../utils/format';
import {parseCoin} from '../utils/coin-param';
import {parsePaymentTarget} from '../utils/scan-parse';
import {ScanField} from '../components/ScanField';
import {useT} from '../i18n';

const UTXO_ADDRESS_COINS = [CoinType.BTC, CoinType.BCH, CoinType.FCH, CoinType.DOGE];

/** What MyCoins showed Safe, and the payment it asks for (raw amount, in the coin's smallest unit). */
interface SafeSend {
  json: string;
  payTo: string;
  payAmount: string;
  utxo?: ReturnType<typeof buildSafeRequest>;
  eth?: ReturnType<typeof buildSafeEthRequest>;
}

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
  const [showAdvancedFee, setShowAdvancedFee] = useState(false);
  const minFeeRate = coin ? getMinFeeRate(coin) : 1;
  const defaultFeeRate = coin ? DEFAULT_FEE_RATES[coin] ?? minFeeRate : 1;
  const [feeRateInput, setFeeRateInput] = useState(String(defaultFeeRate));
  // Watch-only send signed by Safe: the request shown as QR, and Safe's signed TX
  // scanned or pasted back, checked, then broadcast once the user says so.
  const [safeRequest, setSafeRequest] = useState<SafeSend | null>(null);
  const [signedParts, setSignedParts] = useState<string[]>([]);
  const [showSignedScanner, setShowSignedScanner] = useState(false);
  const [showPasteSigned, setShowPasteSigned] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [signedReady, setSignedReady] = useState<{hex: string; fee: string} | null>(null);
  const [signError, setSignError] = useState<string | null>(null);
  const isWatchOnly = !!activeKey?.isWatchOnly;
  const isUtxo = coin ? COINS[coin].model === 'utxo' : false;

  // Rate that will actually be used: the typed value (or default), clamped to the
  // network floor. send-service applies the same clamp, so the preview can't lie.
  const parsedRate = Number(feeRateInput.trim());
  const chosenRate = Number.isInteger(parsedRate) && parsedRate > 0 ? parsedRate : defaultFeeRate;
  const effectiveFeeRate = Math.max(chosenRate, minFeeRate);
  // "Max": every coin of the sender (UTXO coins), kept so the send spends exactly
  // these; the amount follows the fee rate. Typing an amount ends it.
  const [maxPool, setMaxPool] = useState<any[] | null>(null);
  const maxPlan = useMemo(() => {
    if (!maxPool || !coin) return null;
    try {
      return maxUtxoSend(coin, maxPool, effectiveFeeRate, isWatchOnly);
    } catch {
      return null;
    }
  }, [maxPool, coin, effectiveFeeRate, isWatchOnly]);
  useEffect(() => {
    if (maxPool && coin) setAmount(maxPlan ? amountFromRaw(maxPlan.amountSats, COINS[coin].decimals) : '');
  }, [maxPool, maxPlan, coin]);

  if (!coin || !balances[coin]) {
    return <Navigate to="/dashboard" replace />;
  }

  const config = COINS[coin];
  const color = coinColor(coin);
  const balance = balances[coin];
  // Estimate for a typical 1-input / 2-output transaction; for Max, its own fee.
  const estFeeRaw = maxPlan ? String(maxPlan.fee) : String(estimateUtxoFee(effectiveFeeRate));

  // The sender's address: on BTC, Safe signs from the key's bc1q… address.
  const senderAddress = () =>
    coin === CoinType.BTC && isWatchOnly
      ? btcAddressPair(balance.address)?.segwit ?? balance.address
      : balance.address;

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

  const handleMax = async () => {
    setError('');
    setLoading(true);
    try {
      if (isUtxo) {
        const utxos = await fetchUtxos(coin, senderAddress(), '');
        // Throws when the coins can't pay the fee.
        maxUtxoSend(coin, utxos, effectiveFeeRate, isWatchOnly);
        setMaxPool(utxos);
      } else {
        setMaxPool(null);
        setAmount(amountFromRaw(await maxAccountSend(coin, balance.balanceRaw), config.decimals));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const openPasswordModal = async () => {
    setError('');
    if (!recipient.trim()) {
      setError(t('send.enterRecipient'));
      return;
    }
    if (UTXO_ADDRESS_COINS.includes(coin) && addressProblem(coin, recipient)) {
      setError(t('send.invalidAddress', {ticker: config.ticker}));
      return;
    }
    if (!amount.trim() || parseFloat(amount) <= 0) {
      setError(t('send.enterValidAmount'));
      return;
    }
    if (isWatchOnly) {
      if (!canSignWithSafe(coin)) {
        setError(t('send.safeNotSignable', {ticker: config.ticker}));
        return;
      }
      await startSafeSign();
      return;
    }
    setPassword('');
    setModalError('');
    setShowPasswordModal(true);
  };

  /** Picks the coins and shows the unsigned request for Safe. */
  const startSafeSign = async () => {
    setLoading(true);
    try {
      const amountStr = amount.trim();
      if (!isUtxo) {
        // ETH, USDT, USDC: no coins to pick; nonce and gas instead.
        await startSafeSignEth(amountStr);
        return;
      }
      // BTC: the sender is the bc1q… address; coins of the classic 1… address of the
      // same key are listed too, and go to Safe with their previous TXs.
      const fromAddress = senderAddress();
      const utxos = maxPlan ? maxPlan.utxos : await fetchUtxos(coin, fromAddress, amountStr);
      if (!utxos || utxos.length === 0) {
        throw new Error(t('send.noCash'));
      }
      let built = buildSafeRequest({
        coin,
        fromAddress,
        toAddress: recipient.trim(),
        amountSats: parseAmountSats(amountStr, coin),
        satPerByte: effectiveFeeRate,
        utxos: utxos.map((u: any) => ({txid: u.txid, vout: u.vout, value: u.value, scriptPubKey: u.scriptPubKey})),
      });
      if (built.needPrevTxs.length > 0) {
        const prevTxs: Record<string, string> = {};
        for (const txid of built.needPrevTxs) prevTxs[txid] = await fetchRawTx(coin, txid);
        built = attachPrevTxs(built, prevTxs);
      }
      setSignedParts([]);
      setSignError(null);
      const pay = built.request.outputs[0];
      setSafeRequest({json: built.json, payTo: pay.owner, payAmount: String(pay.value), utxo: built});
    } catch (err) {
      setSendResult({success: false, message: (err as Error).message || t('send.unknownError')});
    } finally {
      setLoading(false);
    }
  };

  /**
   * ETH, USDT or USDC: the unsigned EIP-1559 TX for Safe, with this moment's nonce and gas.
   * The balance must cover the amount and the most the gas can cost (in ETH, for tokens too).
   */
  const startSafeSignEth = async (amountStr: string) => {
    const fromAddress = balance.address;
    const amountRaw = parseAmountRaw(amountStr, coin);
    const params = await fetchEthTxParams(coin, fromAddress);
    const built = buildSafeEthRequest({coin, fromAddress, toAddress: recipient.trim(), amount: amountRaw, ...params});
    const ethBalance = BigInt(balances[CoinType.ETH]?.balanceRaw || '0');
    const short =
      coin === CoinType.ETH
        ? amountRaw + built.maxFee > ethBalance
        : amountRaw > BigInt(balance.balanceRaw || '0') || built.maxFee > ethBalance;
    if (short) throw new Error(t('send.insufficientFunds'));
    setSignedParts([]);
    setSignError(null);
    setSafeRequest({
      json: built.json,
      payTo: toChecksumAddress(recipient.trim()),
      payAmount: amountRaw.toString(),
      eth: built,
    });
  };

  /** Whether joined signed-TX text is one whole TX of the request's kind. */
  const isWholeSigned = (hex: string) =>
    safeRequest?.eth ? isWholeSignedEthTx(hex) : joinSignedParts([hex]).complete;

  const closeSafeSign = () => {
    setSafeRequest(null);
    setSignedParts([]);
    setShowSignedScanner(false);
    setShowPasteSigned(false);
    setSignedReady(null);
    setSignError(null);
  };

  /** Adds signed-TX text (a scan or a paste) and checks it once whole. */
  const acceptSignedParts = (values: string[]) => {
    if (!safeRequest) return;
    setSignError(null);
    const added = values.map(v => v.replace(/\s+/g, '')).filter(v => v.length > 0);
    if (added.length === 0 || added.some(v => !/^[0-9a-fA-F]+$/.test(v))) {
      setSignError(t('send.safeNotHex'));
      return;
    }
    // After a whole TX (checked, or refused at the prompt) a new scan starts over.
    const previous = joinSignedParts(signedParts, isWholeSigned).complete ? [] : signedParts;
    const parts = [...previous, ...added];
    const joined = orderSignedParts(parts, isWholeSigned);
    if (!joined.complete) {
      setSignedParts(parts);
      return;
    }
    // The fee: exact on UTXO chains; on ETH the most the gas can cost, in wei.
    let checked: {fee: string};
    try {
      if (safeRequest.eth) {
        checkSignedEthTx(joined.hex, safeRequest.eth.request);
        checked = {fee: safeRequest.eth.maxFee.toString()};
      } else {
        const u = safeRequest.utxo!;
        checked = {fee: String(checkSignedTx(joined.hex, u.request, coin, u.maxFee).fee)};
      }
    } catch (err) {
      setSignedParts([]);
      setSignError(t('send.safeMismatch', {reason: (err as Error).message}));
      return;
    }
    // Kept as one whole TX, so the next scan knows this set is finished.
    setSignedParts([joined.hex]);
    setSignedReady({hex: joined.hex, fee: checked.fee});
  };

  /**
   * Paste: a signed TX on the clipboard (Safe for Mac's Copy) is checked at once
   * and goes on to the confirm page; anything else opens the box to paste into.
   */
  const pasteSigned = async () => {
    const clip = (await readClipboardText()).replace(/\s+/g, '');
    if (/^[0-9a-fA-F]+$/.test(clip)) {
      acceptSignedParts([clip]);
    } else {
      setShowPasteSigned(true);
    }
  };

  const broadcastSigned = async (rawHex: string, fee: string) => {
    if (!safeRequest || broadcasting) return;
    setSignError(null);
    setBroadcasting(true);
    try {
      const txid = await broadcastRaw(coin, rawHex);
      addPendingTx({
        txid,
        coin,
        fromAddress: balance.address,
        toAddress: safeRequest.payTo,
        amount: safeRequest.payAmount,
        // ETH: the gas actually used is known only once mined; the balance refresh shows it.
        fee: safeRequest.eth ? '0' : fee,
        timestamp: Date.now(),
        balanceAtSend: balance.status === 'ok' ? balance.balanceRaw : undefined,
      });
      closeSafeSign();
      setSendResult({success: true, message: t('send.broadcastOk'), txid});
    } catch (err) {
      // Back to the prompt with the error: Broadcast is one click to try again.
      setSignError(`${t('send.sendFailed')}: ${(err as Error).message}`);
    } finally {
      setBroadcasting(false);
    }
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
        feeRate: isUtxo ? effectiveFeeRate : undefined,
        utxos: maxPlan?.utxos,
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
        fee: isUtxo ? estFeeRaw : '0', // estimate for UTXO; exact fee depends on inputs selected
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
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
          <label htmlFor="amt">{t('send.amountLabel', {ticker: config.ticker})}</label>
          <button
            type="button"
            className="btn-secondary"
            style={{color, borderColor: color, padding: '2px 12px', marginBottom: 'var(--space-xs)'}}
            onClick={handleMax}
            disabled={loading}>
            {t('send.max')}
          </button>
        </div>
        <input
          id="amt"
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={e => {
            setMaxPool(null);
            setAmount(e.target.value);
          }}
          placeholder="0.00"
        />
        {maxPlan && (
          <div style={{fontSize: 'var(--font-sm)', color: 'var(--color-text-secondary)', marginTop: 'var(--space-xs)'}}>
            <div>
              {t('send.maxNote', {
                count: maxPlan.utxos.length,
                total: formatCoinBalance(String(maxPlan.amountSats + maxPlan.fee), coin),
                fee: formatCoinBalance(String(maxPlan.fee), coin),
                ticker: config.ticker,
              })}
            </div>
            {maxPlan.small.count > 0 && (
              <div>
                {t('send.maxSmall', {
                  count: maxPlan.small.count,
                  value: formatCoinBalance(String(maxPlan.small.value), coin),
                  ticker: config.ticker,
                })}
              </div>
            )}
            {maxPlan.over.count > 0 && (
              <div>
                {t('send.maxOver', {
                  count: maxPlan.over.count,
                  value: formatCoinBalance(String(maxPlan.over.value), coin),
                  ticker: config.ticker,
                  max: MAX_SEND_INPUTS,
                })}
              </div>
            )}
            {String(maxPlan.listedTotal) !== balance.balanceRaw && (
              <div>
                {t(BigInt(maxPlan.listedTotal) > BigInt(balance.balanceRaw || '0') ? 'send.maxListedMore' : 'send.maxListed', {
                  listed: formatCoinBalance(String(maxPlan.listedTotal), coin),
                  balance: formatCoinBalance(balance.balanceRaw, coin),
                  ticker: config.ticker,
                })}
              </div>
            )}
          </div>
        )}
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
            <button
              type="button"
              className="btn-ghost"
              style={{float: 'right', color, padding: 0}}
              onClick={() => setShowAdvancedFee(v => !v)}>
              {t('send.feeAdvanced')}
            </button>
          </div>
          <div>
            {effectiveFeeRate}/byte · {t('send.feeEstimate', {fee: formatCoinBalance(estFeeRaw, coin), ticker: config.ticker})}
          </div>
          {showAdvancedFee ? (
            <>
              <div style={{fontSize: 'var(--font-sm)', marginTop: 'var(--space-sm)'}}>{t('send.feeCustomLabel')}</div>
              <input
                type="text"
                inputMode="numeric"
                value={feeRateInput}
                onChange={e => setFeeRateInput(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder={String(defaultFeeRate)}
              />
              <div style={{fontSize: 'var(--font-sm)', color: 'var(--color-text-secondary)'}}>
                {t('send.feeMinNote', {min: minFeeRate})}
              </div>
            </>
          ) : (
            <div style={{fontSize: 'var(--font-sm)', color: 'var(--color-text-secondary)'}}>{t('send.feeUsesDefault')}</div>
          )}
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
        {loading
          ? t('send.sending')
          : isWatchOnly
            ? t('send.safeSign')
            : t('send.sendTicker', {ticker: config.ticker})}
      </button>

      {safeRequest && !showSignedScanner && !showPasteSigned && !signedReady && (
        <SafeSignModal
          chunks={qrChunks(safeRequest.json)}
          text={safeRequest.json}
          scannedParts={joinSignedParts(signedParts, isWholeSigned).complete ? 0 : signedParts.length}
          error={signError}
          color={color}
          onScanSigned={() => setShowSignedScanner(true)}
          onPasteSigned={pasteSigned}
          onClose={closeSafeSign}
        />
      )}

      {safeRequest && showSignedScanner && (
        <QrScannerModal
          title={t('send.safeScanSigned')}
          onClose={() => setShowSignedScanner(false)}
          onResult={text => {
            setShowSignedScanner(false);
            acceptSignedParts([text]);
          }}
        />
      )}

      {safeRequest && showPasteSigned && (
        <PasteSignedModal
          color={color}
          onSubmit={hex => {
            setShowPasteSigned(false);
            acceptSignedParts([hex]);
          }}
          onClose={() => setShowPasteSigned(false)}
        />
      )}

      {safeRequest && signedReady && (
        <div className="modal-backdrop">
          <div className="modal-panel" style={{textAlign: 'center'}}>
            {broadcasting ? (
              <div style={{padding: 'var(--space-lg)'}}>{t('send.safeBroadcasting')}</div>
            ) : (
              <>
                <h2>{t('send.safeConfirmTitle')}</h2>
                <PaymentHighlight
                  amount={`${formatCoinBalance(safeRequest.payAmount, coin)} ${config.ticker}`}
                  to={safeRequest.payTo}
                  color={color}
                />
                {signError && (
                  <>
                    <div style={{color: 'var(--color-error)', marginBottom: 'var(--space-sm)'}}>{signError}</div>
                    {safeRequest.eth && <div className="desc">{t('send.safeBroadcastAgain')}</div>}
                  </>
                )}
                <div className="desc" style={{whiteSpace: 'pre-line', marginBottom: 'var(--space-md)'}}>
                  {safeRequest.eth
                    ? t('send.safeConfirmEthFee', {fee: formatCoinBalance(signedReady.fee, CoinType.ETH)})
                    : t('send.safeConfirmFee', {fee: formatCoinBalance(signedReady.fee, coin), ticker: config.ticker})}
                </div>
                <button
                  className="btn"
                  style={{background: color, width: '100%', marginBottom: 'var(--space-sm)'}}
                  onClick={() => broadcastSigned(signedReady.hex, signedReady.fee)}>
                  {t('send.safeBroadcast')}
                </button>
                <button
                  className="btn-ghost"
                  style={{width: '100%'}}
                  onClick={() => {
                    setSignedReady(null);
                    setSignError(null);
                  }}>
                  {t('common.cancel')}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {showPasswordModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowPasswordModal(false)}>
          <div className="modal-panel" onClick={e => e.stopPropagation()}>
            <h2>{t('send.confirmPassword')}</h2>
            {coin === CoinType.FCH ? (
              <>
                <div className="desc">{t('send.sendTo', {amount, ticker: config.ticker})}</div>
                <div className="addr">{recipient}</div>
              </>
            ) : (
              <PaymentHighlight amount={`${amount.trim()} ${config.ticker}`} to={recipient.trim()} color={color} />
            )}
            {isUtxo && coin !== CoinType.FCH && (
              <div className="desc" style={{marginBottom: 'var(--space-sm)'}}>
                {t('send.payFeeEstimate', {fee: formatCoinBalance(estFeeRaw, coin), ticker: config.ticker})}
              </div>
            )}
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
