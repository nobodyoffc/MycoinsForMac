import {useEffect, useMemo, useRef, useState} from 'react';
import {ScanField} from './ScanField';
import {useT} from '../i18n';
import {CoinType, pubKeyToAddress, pubKeyToBtcSegwitAddress} from '../crypto/address';
import {getPublicKey} from '../crypto/keys';
import {
  Bip39Error,
  bip32PathFor,
  bip32PrivateKey,
  formatBip32Path,
  mnemonicToEntropy,
  mnemonicToSeed,
  normalizeMnemonic,
  parseBip32Path,
  toEip55,
} from '../crypto/bip39';

/**
 * Add Key → Mnemonic: ports keys from another wallet's BIP39 phrase, as
 * Freer and Safe do and as MyCoins for Android and iOS do
 * (`src/components/MnemonicImportPanel.tsx` there). The user picks the path
 * the old wallet used, pages through its addresses shown the way that wallet
 * showed them, and ticks the ones to keep. Only the chains MyCoins handles
 * are offered: a key from a SegWit, LTC or TRX path would hold funds MyCoins
 * can't see or spend. The phrase is never saved.
 */
type Coin = 'FID' | 'BTC' | 'bc1q' | 'BCH' | 'DOGE' | 'ETH';
const COINS: Coin[] = ['FID', 'BTC', 'bc1q', 'BCH', 'DOGE', 'ETH'];

const PRESETS: {key: string; template: string | null}[] = [
  {key: 'presetBtc', template: "m/44'/0'/0'/0/i"},
  {key: 'presetBtcSegwit', template: "m/84'/0'/0'/0/i"},
  {key: 'presetBch', template: "m/44'/145'/0'/0/i"},
  {key: 'presetDoge', template: "m/44'/3'/0'/0/i"},
  {key: 'presetEth', template: "m/44'/60'/0'/0/i"},
  {key: 'presetCustom', template: null},
];

const PAGE_SIZE = 10;
/** The last page still keeps every index below 2^31. */
const MAX_START = 0x80000000 - PAGE_SIZE;

function addressOf(pubKey: Uint8Array, coin: Coin): string {
  switch (coin) {
    case 'FID':
      return pubKeyToAddress(pubKey, CoinType.FCH);
    case 'BTC':
      return pubKeyToAddress(pubKey, CoinType.BTC);
    case 'bc1q':
      return pubKeyToBtcSegwitAddress(pubKey);
    case 'BCH':
      return pubKeyToAddress(pubKey, CoinType.BCH);
    case 'DOGE':
      return pubKeyToAddress(pubKey, CoinType.DOGE);
    case 'ETH':
      return toEip55(pubKeyToAddress(pubKey, CoinType.ETH));
  }
}

interface Props {
  onImport: (privKeys: Uint8Array[]) => Promise<void>;
}

export function MnemonicImportPanel({onImport}: Props) {
  const t = useT();
  const [phrase, setPhrase] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [presetIndex, setPresetIndex] = useState(0);
  const [customTemplate, setCustomTemplate] = useState("m/44'/0'/0'/0/i");
  const [coin, setCoin] = useState<Coin>('FID');
  const [start, setStart] = useState(0);
  const [picks, setPicks] = useState<string[]>([]);
  const [rows, setRows] = useState<{path: string; address: string}[]>([]);
  const [pathError, setPathError] = useState<string | null>(null);
  const [jumpTo, setJumpTo] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  // The last seed and what it came from, so paging skips PBKDF2.
  const seedCache = useRef<{key: string; seed: Uint8Array} | null>(null);

  const normalized = normalizeMnemonic(phrase);
  const template = PRESETS[presetIndex].template ?? customTemplate;

  const status = useMemo((): {valid: boolean; message: string | null} => {
    if (!normalized) {
      return {valid: false, message: null};
    }
    try {
      mnemonicToEntropy(normalized);
      return {valid: true, message: t('addKey.mnemonicValid', {n: normalized.split(' ').length})};
    } catch (e) {
      const err = e as Bip39Error;
      switch (err.kind) {
        case 'unknownWord':
          return {valid: false, message: t('addKey.mnemonicUnknownWord', {word: err.detail})};
        case 'wordCount':
          return {valid: false, message: t('addKey.mnemonicWordCount', {n: err.detail})};
        case 'checksum':
          return {valid: false, message: t('addKey.mnemonicChecksum')};
        default:
          return {valid: false, message: null};
      }
    }
  }, [normalized, t]);

  const seedFor = async (p: string, pass: string): Promise<Uint8Array> => {
    const key = `${p}\u0000${pass}`;
    if (seedCache.current?.key === key) {
      return seedCache.current.seed;
    }
    seedCache.current?.seed.fill(0);
    const seed = await mnemonicToSeed(p, pass);
    seedCache.current = {key, seed};
    return seed;
  };

  // Drop the cached seed when the panel goes away.
  useEffect(
    () => () => {
      seedCache.current?.seed.fill(0);
    },
    [],
  );

  useEffect(() => {
    setPathError(null);
    if (!status.valid) {
      setRows([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const seed = await seedFor(normalized, passphrase);
        const page = [];
        for (let n = 0; n < PAGE_SIZE; n++) {
          const path = bip32PathFor(template, start + n);
          const priv = bip32PrivateKey(seed, path);
          const pub = getPublicKey(priv, true);
          priv.fill(0);
          page.push({path: formatBip32Path(path), address: addressOf(pub, coin)});
        }
        if (!cancelled) {
          setRows(page);
        }
      } catch (e) {
        if (!cancelled) {
          setRows([]);
          setPathError((e as Error).message);
        }
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // seedFor reads only its arguments and the cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, passphrase, template, coin, start, status.valid]);

  // Another phrase or passphrase makes every path a different key: start over.
  const keyChanged = () => {
    setPicks([]);
    setStart(0);
  };

  const togglePick = (path: string) =>
    setPicks(p => (p.includes(path) ? p.filter(x => x !== path) : [...p, path]));

  const handleImport = async () => {
    if (!status.valid || picks.length === 0) {
      return;
    }
    setError('');
    setWorking(true);
    try {
      const seed = await seedFor(normalized, passphrase);
      await onImport(picks.map(path => bip32PrivateKey(seed, parseBip32Path(path))));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };

  const pill = (active: boolean) => `pill${active ? ' active' : ''}`;

  return (
    <div>
      <div className="form-group">
        <label>{t('addKey.mnemonicPhrase')}</label>
        <ScanField
          variant="corner"
          title={t('addKey.scanTitle', {label: t('addKey.mnemonicPhrase')})}
          hint={t('addKey.scanHintDefault')}
          onScan={text => {
            setPhrase(text);
            keyChanged();
          }}>
          <textarea
            className="mono"
            value={phrase}
            onChange={e => {
              setPhrase(e.target.value);
              keyChanged();
            }}
            placeholder={t('addKey.mnemonicPlaceholder')}
            rows={3}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
          />
        </ScanField>
        {status.message && (
          <div
            style={{
              color: status.valid ? 'var(--color-success)' : 'var(--color-error)',
              fontSize: 'var(--font-sm)',
              marginTop: 4,
            }}>
            {status.message}
          </div>
        )}
      </div>

      <div className="form-group">
        <label>{t('addKey.mnemonicPassphrase')}</label>
        <input
          type="password"
          value={passphrase}
          onChange={e => {
            setPassphrase(e.target.value);
            keyChanged();
          }}
          placeholder={t('addKey.mnemonicPassphrasePlaceholder')}
          autoComplete="off"
        />
      </div>

      <div className="form-group">
        <label>{t('addKey.mnemonicPath')}</label>
        <div className="pill-row">
          {PRESETS.map((p, i) => (
            <button
              key={p.key}
              type="button"
              className={pill(presetIndex === i)}
              onClick={() => {
                setPresetIndex(i);
                setStart(0);
              }}>
              {t(`addKey.${p.key}`)}
            </button>
          ))}
        </div>
        {PRESETS[presetIndex].template ? (
          <div className="mono" style={{color: 'var(--color-text-secondary)', fontSize: 'var(--font-sm)'}}>
            {PRESETS[presetIndex].template}
          </div>
        ) : (
          <input
            className="mono"
            value={customTemplate}
            onChange={e => setCustomTemplate(e.target.value)}
            placeholder={t('addKey.mnemonicCustomPath')}
            spellCheck={false}
            autoComplete="off"
          />
        )}
        {pathError && (
          <div style={{color: 'var(--color-error)', fontSize: 'var(--font-sm)', marginTop: 4}}>{pathError}</div>
        )}
      </div>

      <div className="form-group">
        <label>{t('addKey.mnemonicShowAs')}</label>
        <div className="pill-row">
          {COINS.map(c => (
            <button key={c} type="button" className={pill(coin === c)} onClick={() => setCoin(c)}>
              {c}
            </button>
          ))}
        </div>
      </div>

      {rows.map(row => {
        const picked = picks.includes(row.path);
        return (
          <label
            key={row.path}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-md)',
              padding: '6px 0',
              borderBottom: '1px solid var(--color-border)',
              cursor: 'pointer',
            }}>
            <input type="checkbox" checked={picked} onChange={() => togglePick(row.path)} />
            <div style={{flex: 1, minWidth: 0}}>
              <div
                className="mono"
                title={t('addKey.mnemonicCopy')}
                style={{wordBreak: 'break-all', cursor: 'copy'}}
                onClick={e => {
                  // Copy without toggling the row.
                  e.preventDefault();
                  navigator.clipboard.writeText(row.address);
                }}>
                {row.address}
              </div>
              <div className="mono" style={{fontSize: 11, color: 'var(--color-text-secondary)'}}>
                {row.path}
              </div>
            </div>
          </label>
        );
      })}

      {rows.length > 0 && (
        <div style={{display: 'flex', alignItems: 'center', gap: 'var(--space-md)', flexWrap: 'wrap', marginTop: 8}}>
          <button
            type="button"
            className="pill"
            disabled={start === 0}
            onClick={() => setStart(Math.max(0, start - PAGE_SIZE))}>
            {t('addKey.mnemonicPrev')}
          </button>
          <span>{`#${start} – #${start + PAGE_SIZE - 1}`}</span>
          <button
            type="button"
            className="pill"
            disabled={start >= MAX_START}
            onClick={() => setStart(Math.min(MAX_START, start + PAGE_SIZE))}>
            {t('addKey.mnemonicNext')}
          </button>
          <input
            style={{width: 100}}
            value={jumpTo}
            onChange={e => setJumpTo(e.target.value.replace(/\D/g, '').slice(0, 10))}
            placeholder={t('addKey.mnemonicIndex')}
            inputMode="numeric"
          />
          <button
            type="button"
            className="pill"
            disabled={!jumpTo}
            onClick={() => {
              setStart(Math.min(MAX_START, Number(jumpTo)));
              setJumpTo('');
            }}>
            {t('addKey.mnemonicGo')}
          </button>
          {picks.length > 0 && (
            <span style={{color: 'var(--color-primary)'}}>{t('addKey.mnemonicSelected', {n: picks.length})}</span>
          )}
        </div>
      )}

      <p style={{color: 'var(--color-text-secondary)', fontSize: 'var(--font-sm)', margin: 'var(--space-lg) 0'}}>
        {t('addKey.mnemonicNote')}
      </p>

      {error && <div style={{color: 'var(--color-error)', marginBottom: 'var(--space-md)'}}>{error}</div>}

      <button
        className="btn"
        style={{width: '100%', padding: '10px 16px'}}
        onClick={handleImport}
        disabled={working || !status.valid || picks.length === 0}>
        {working ? t('addKey.working') : t('addKey.mnemonicImport', {n: picks.length})}
      </button>
    </div>
  );
}
