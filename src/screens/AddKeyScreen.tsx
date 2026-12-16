import {useState} from 'react';
import {SecretKdf, DEFAULT_SECRET_KDF} from '../crypto/kdf';
import {useNavigate} from 'react-router-dom';
import {useAccountStore} from '../store/account-store';
import {ScanField} from '../components/ScanField';
import {MnemonicImportPanel} from '../components/MnemonicImportPanel';
import {useT, type TFunc} from '../i18n';
import {detectPrikeyFormat, type PrikeyFormat} from '../utils/prikey-format';
import {appAlert, appConfirm} from '../components/AppDialog';

// 'prikey' takes a hex prikey, a WIF prikey or a key cipher JSON; which one is
// recognized from the text itself.
type ImportMode = 'random' | 'prikey' | 'secret' | 'mnemonic' | 'pubkey';

const MODES: {key: ImportMode; labelKey: string; descKey: string}[] = [
  {key: 'random', labelKey: 'addKey.modeRandomLabel', descKey: 'addKey.modeRandomDesc'},
  {key: 'prikey', labelKey: 'addKey.modeImportLabel', descKey: 'addKey.modeImportDesc'},
  {key: 'secret', labelKey: 'addKey.modeSecretLabel', descKey: 'addKey.modeSecretDesc'},
  {key: 'mnemonic', labelKey: 'addKey.modeMnemonicLabel', descKey: 'addKey.modeMnemonicDesc'},
  {key: 'pubkey', labelKey: 'addKey.modePubkeyLabel', descKey: 'addKey.modePubkeyDesc'},
];

function inputLabel(t: TFunc, mode: ImportMode): string {
  switch (mode) {
    case 'prikey': return t('addKey.labelPrikey');
    case 'secret': return t('addKey.labelSecretString');
    case 'pubkey': return t('addKey.labelPublicKeyHex');
    default: return '';
  }
}

function inputPlaceholder(t: TFunc, mode: ImportMode): string {
  switch (mode) {
    case 'prikey': return t('addKey.placeholderPrikey');
    case 'secret': return t('addKey.placeholderSecret');
    case 'pubkey': return t('addKey.placeholderPubkey');
    default: return '';
  }
}

function scanHint(t: TFunc, mode: ImportMode): string {
  switch (mode) {
    case 'prikey':
      return t('addKey.scanHintPrikey');
    case 'pubkey':
      return t('addKey.scanHintPubkey');
    default:
      return t('addKey.scanHintDefault');
  }
}

const FORMAT_KEYS: Record<PrikeyFormat, string> = {
  hex: 'addKey.formatHex',
  wif: 'addKey.formatWif',
  cipher: 'addKey.formatCipher',
};

export function AddKeyScreen() {
  const t = useT();
  const navigate = useNavigate();
  const addRandomKey = useAccountStore(s => s.addRandomKey);
  const importKeyHex = useAccountStore(s => s.importKeyHex);
  const importKeyWIF = useAccountStore(s => s.importKeyWIF);
  const importKeyFromSecret = useAccountStore(s => s.importKeyFromSecret);
  const importPublicKey = useAccountStore(s => s.importPublicKey);
  const importKeyCipher = useAccountStore(s => s.importKeyCipher);
  const importPrivateKeys = useAccountStore(s => s.importPrivateKeys);

  const [mode, setMode] = useState<ImportMode>('random');
  const [inputValue, setInputValue] = useState('');
  const [cipherPassword, setCipherPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Secret mode: Argon2id (default) or SHA256, matching Freer and Safe.
  const [secretKdf, setSecretKdf] = useState<SecretKdf>(DEFAULT_SECRET_KDF);
  const [kdfProgress, setKdfProgress] = useState<number | null>(null);

  // Only meaningful in 'prikey' mode: what the pasted text looks like.
  const prikeyFormat = mode === 'prikey' ? detectPrikeyFormat(inputValue) : null;

  const handleAdd = async () => {
    setError('');
    // SHA256 makes a weak phrase easy to brute-force; confirm first, as Freer does.
    if (
      mode === 'secret' &&
      secretKdf === 'sha256' &&
      !(await appConfirm(`${t('addKey.kdfSha256WarnTitle')}\n\n${t('addKey.kdfSha256WarnMsg')}`))
    ) {
      return;
    }
    setLoading(true);
    try {
      let entry;
      switch (mode) {
        case 'random':
          entry = await addRandomKey();
          break;
        case 'prikey':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterPrikey'));
          if (prikeyFormat === 'hex') {
            entry = await importKeyHex(inputValue.trim());
          } else if (prikeyFormat === 'wif') {
            entry = await importKeyWIF(inputValue.trim());
          } else if (prikeyFormat === 'cipher') {
            if (!cipherPassword) throw new Error(t('addKey.errorEnterCipherPassword'));
            // A Freer cipher derives its key with Argon2id: seconds in JavaScript.
            entry = await importKeyCipher(inputValue.trim(), cipherPassword, setKdfProgress);
          } else {
            throw new Error(t('addKey.errorUnknownPrikey'));
          }
          break;
        case 'secret':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterSecret'));
          entry = await importKeyFromSecret(
            inputValue.trim(),
            secretKdf,
            secretKdf === 'argon2id' ? setKdfProgress : undefined,
          );
          break;
        case 'pubkey':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterPubkey'));
          entry = await importPublicKey(inputValue.trim());
          break;
      }
      void appAlert(t('addKey.keyAdded', {id: entry!.id}));
      navigate('/keys');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      setKdfProgress(null);
    }
  };

  const activeMode = MODES.find(m => m.key === mode);
  const isSecret = mode === 'secret';
  const needsInput = mode !== 'random' && mode !== 'mnemonic';

  const handleMnemonicImport = async (privKeys: Uint8Array[]) => {
    const {added, skipped} = await importPrivateKeys(privKeys);
    if (added.length === 0) {
      throw new Error(t('addKey.mnemonicAllHere'));
    }
    void appAlert(t('addKey.mnemonicDone', {added: added.length, skipped}));
    navigate('/keys');
  };

  return (
    <div>
      <h1 className="page-title">{t('addKey.title')}</h1>

      <div className="section-title" style={{marginTop: 0}}>{t('addKey.source')}</div>
      <div className="pill-row">
        {MODES.map(m => (
          <button
            key={m.key}
            className={`pill${mode === m.key ? ' active' : ''}`}
            onClick={() => {
              setMode(m.key);
              setInputValue('');
              setCipherPassword('');
              setSecretKdf(DEFAULT_SECRET_KDF);
              setError('');
            }}>
            {t(m.labelKey)}
          </button>
        ))}
      </div>
      <p
        style={{
          color: 'var(--color-text-secondary)',
          fontSize: 'var(--font-sm)',
          marginBottom: 'var(--space-lg)',
        }}>
        {activeMode && t(activeMode.descKey)}
      </p>

      {needsInput && (
        <>
          <div className="form-group">
            <label>{inputLabel(t, mode)}</label>
            {isSecret ? (
              // Shown, not masked: the key comes from exactly these characters,
              // so the user has to be able to check them.
              <input
                type="text"
                className="mono"
                value={inputValue}
                onChange={e => setInputValue(e.target.value)}
                placeholder={inputPlaceholder(t, mode)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
              />
            ) : (
              <ScanField
                variant="corner"
                title={t('addKey.scanTitle', {label: inputLabel(t, mode)})}
                hint={scanHint(t, mode)}
                onScan={text => {
                  setInputValue(text);
                  setError('');
                }}>
                <textarea
                  className="mono"
                  value={inputValue}
                  onChange={e => setInputValue(e.target.value)}
                  placeholder={inputPlaceholder(t, mode)}
                  rows={mode === 'prikey' ? 4 : 3}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </ScanField>
            )}
            {prikeyFormat && (
              <p
                style={{
                  color: 'var(--color-primary)',
                  fontSize: 'var(--font-sm)',
                  marginTop: 'var(--space-sm)',
                }}>
                {t('addKey.detectedFormat', {format: t(FORMAT_KEYS[prikeyFormat])})}
              </p>
            )}
          </div>

          {isSecret && (
            <div className="form-group">
              <label>{t('addKey.kdfLabel')}</label>
              <div className="lang-toggle">
                {(['argon2id', 'sha256'] as SecretKdf[]).map(k => (
                  <button
                    key={k}
                    type="button"
                    className={`lang-btn${secretKdf === k ? ' active' : ''}`}
                    onClick={() => setSecretKdf(k)}>
                    {k === 'argon2id' ? t('addKey.kdfArgon2id') : t('addKey.kdfSha256')}
                  </button>
                ))}
              </div>
              <p
                style={{
                  color: 'var(--color-text-secondary)',
                  fontSize: 'var(--font-sm)',
                  marginTop: 'var(--space-sm)',
                }}>
                {secretKdf === 'argon2id'
                  ? t('addKey.kdfArgon2idDesc')
                  : t('addKey.kdfSha256Desc')}
              </p>
            </div>
          )}

          {prikeyFormat === 'cipher' && (
            <div className="form-group">
              <label>{t('addKey.labelPassword')}</label>
              <input
                type="password"
                value={cipherPassword}
                onChange={e => setCipherPassword(e.target.value)}
                placeholder={t('addKey.placeholderCipherPassword')}
              />
            </div>
          )}
        </>
      )}

      {error && (
        <div style={{color: 'var(--color-error)', marginBottom: 'var(--space-md)'}}>
          {error}
        </div>
      )}

      {mode === 'mnemonic' ? (
        <MnemonicImportPanel onImport={handleMnemonicImport} />
      ) : (
        <button
          className="btn"
          style={{width: '100%', padding: '10px 16px'}}
          onClick={handleAdd}
          disabled={loading}>
          {kdfProgress !== null
            ? t('addKey.kdfDeriving', {percent: Math.round(kdfProgress * 100)})
            : loading
            ? t('addKey.working')
            : mode === 'random'
            ? t('addKey.generateKey')
            : t('addKey.importKey')}
        </button>
      )}
    </div>
  );
}
