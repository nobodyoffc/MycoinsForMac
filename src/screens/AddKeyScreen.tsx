import {useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {useAccountStore} from '../store/account-store';
import {ScanField} from '../components/ScanField';
import {MnemonicImportPanel} from '../components/MnemonicImportPanel';
import {useT, type TFunc} from '../i18n';

type ImportMode = 'random' | 'hex' | 'wif' | 'secret' | 'mnemonic' | 'pubkey' | 'cipher';

const MODES: {key: ImportMode; labelKey: string; descKey: string}[] = [
  {key: 'random', labelKey: 'addKey.modeRandomLabel', descKey: 'addKey.modeRandomDesc'},
  {key: 'hex', labelKey: 'addKey.modeHexLabel', descKey: 'addKey.modeHexDesc'},
  {key: 'wif', labelKey: 'addKey.modeWifLabel', descKey: 'addKey.modeWifDesc'},
  {key: 'secret', labelKey: 'addKey.modeSecretLabel', descKey: 'addKey.modeSecretDesc'},
  {key: 'mnemonic', labelKey: 'addKey.modeMnemonicLabel', descKey: 'addKey.modeMnemonicDesc'},
  {key: 'pubkey', labelKey: 'addKey.modePubkeyLabel', descKey: 'addKey.modePubkeyDesc'},
  {key: 'cipher', labelKey: 'addKey.modeCipherLabel', descKey: 'addKey.modeCipherDesc'},
];

function inputLabel(t: TFunc, mode: ImportMode): string {
  switch (mode) {
    case 'hex': return t('addKey.labelPrikeyHex');
    case 'wif': return t('addKey.labelPrikeyWif');
    case 'secret': return t('addKey.labelSecretString');
    case 'cipher': return t('addKey.labelCipherJson');
    case 'pubkey': return t('addKey.labelPublicKeyHex');
    default: return '';
  }
}

function inputPlaceholder(t: TFunc, mode: ImportMode): string {
  switch (mode) {
    case 'hex': return t('addKey.placeholderHex');
    case 'wif': return t('addKey.placeholderWif');
    case 'secret': return t('addKey.placeholderSecret');
    case 'cipher': return t('addKey.placeholderCipher');
    case 'pubkey': return t('addKey.placeholderPubkey');
    default: return '';
  }
}

function scanHint(t: TFunc, mode: ImportMode): string {
  switch (mode) {
    case 'cipher':
      return t('addKey.scanHintCipher');
    case 'pubkey':
      return t('addKey.scanHintPubkey');
    default:
      return t('addKey.scanHintDefault');
  }
}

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

  const handleAdd = async () => {
    setError('');
    setLoading(true);
    try {
      let entry;
      switch (mode) {
        case 'random':
          entry = await addRandomKey();
          break;
        case 'hex':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterHex'));
          entry = await importKeyHex(inputValue.trim());
          break;
        case 'wif':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterWif'));
          entry = await importKeyWIF(inputValue.trim());
          break;
        case 'secret':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterSecret'));
          entry = await importKeyFromSecret(inputValue.trim());
          break;
        case 'pubkey':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterPubkey'));
          entry = await importPublicKey(inputValue.trim());
          break;
        case 'cipher':
          if (!inputValue.trim()) throw new Error(t('addKey.errorEnterCipher'));
          if (!cipherPassword) throw new Error(t('addKey.errorEnterCipherPassword'));
          entry = await importKeyCipher(inputValue.trim(), cipherPassword);
          break;
      }
      window.alert(t('addKey.keyAdded', {id: entry!.id}));
      navigate('/keys');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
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
    window.alert(t('addKey.mnemonicDone', {added: added.length, skipped}));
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
              <input
                type="password"
                value={inputValue}
                onChange={e => setInputValue(e.target.value)}
                placeholder={inputPlaceholder(t, mode)}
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
                  rows={mode === 'cipher' ? 6 : 3}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </ScanField>
            )}
          </div>

          {mode === 'cipher' && (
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
          {loading
            ? t('addKey.working')
            : mode === 'random'
            ? t('addKey.generateKey')
            : t('addKey.importKey')}
        </button>
      )}
    </div>
  );
}
