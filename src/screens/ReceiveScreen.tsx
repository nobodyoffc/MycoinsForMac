import {useState} from 'react';
import {Navigate, useParams} from 'react-router-dom';
import {QRCodeSVG} from 'qrcode.react';
import {useWalletStore} from '../store/wallet-store';
import {COINS} from '../coins/registry';
import {coinColor} from '../utils/format';
import {parseCoin} from '../utils/coin-param';
import {useT} from '../i18n';
import {CoinType} from '../coins/types';
import {btcAddressPair} from '../crypto/address';
import {BtcAddressSwitch, BtcAddressKind} from '../components/BtcAddressSwitch';

export function ReceiveScreen() {
  const t = useT();
  const {coin: coinParam} = useParams();
  const coin = parseCoin(coinParam);
  const balance = useWalletStore(s => (coin ? s.balances[coin] : null));
  const [copied, setCopied] = useState(false);
  // BTC: the key's bc1q… address by default, or its classic 1… address.
  const [btcKind, setBtcKind] = useState<BtcAddressKind>('segwit');

  if (!coin || !balance) {
    return <Navigate to="/dashboard" replace />;
  }

  const config = COINS[coin];
  const color = coinColor(coin);
  const btcPair = coin === CoinType.BTC ? btcAddressPair(balance.address) : null;
  const address = btcPair ? btcPair[btcKind] : balance.address;

  const handleCopy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div>
      <div
        className="coin-hero"
        style={{background: color + '15', paddingTop: 'var(--space-lg)'}}>
        <div className="coin-hero-name" style={{fontWeight: 700}}>
          {t('receive.title', {coin: config.name})}
        </div>
      </div>

      {btcPair && (
        <div style={{marginTop: 'var(--space-md)'}}>
          <BtcAddressSwitch value={btcKind} onChange={setBtcKind} />
        </div>
      )}

      <div className="qr-container">
        {address ? (
          <div
            style={{
              background: '#fff',
              padding: 16,
              borderRadius: 12,
              border: '1px solid var(--color-border)',
            }}>
            <QRCodeSVG value={address} size={200} level="M" />
          </div>
        ) : (
          <div
            style={{
              width: 200,
              height: 200,
              background: 'var(--color-border)',
              borderRadius: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-text-light)',
            }}>
            {t('receive.noAddress')}
          </div>
        )}
      </div>

      <div className="card" style={{marginBottom: 'var(--space-lg)'}}>
        <div
          style={{
            fontSize: 'var(--font-sm)',
            color: 'var(--color-text-secondary)',
            marginBottom: 'var(--space-sm)',
          }}>
          {t('receive.addressLabel', {ticker: config.ticker})}
        </div>
        <div
          className="mono"
          style={{
            fontSize: 'var(--font-sm)',
            userSelect: 'all',
            wordBreak: 'break-all',
          }}>
          {address}
        </div>
      </div>

      <button
        className="btn"
        style={{background: color, width: '100%', padding: '10px 16px'}}
        onClick={handleCopy}>
        {copied ? `${t('common.copied')} ✓` : t('receive.copyAddress')}
      </button>
    </div>
  );
}
