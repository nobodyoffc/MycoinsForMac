import {useState} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';
import {deriveAccountId} from '../account/account';
import {useAccountStore} from '../store/account-store';
import {useT} from '../i18n';

export function CreateAccountScreen() {
  const t = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const createNewAccount = useAccountStore(s => s.createNewAccount);

  const seedPassword = (location.state as {password?: string} | null)?.password ?? '';
  const [password, setPassword] = useState(seedPassword);
  const [confirmPassword, setConfirmPassword] = useState(seedPassword);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const accountId = password ? deriveAccountId(password) : '';

  const handleCreate = async () => {
    if (!password.trim()) {
      setError(t('createAccount.enterPassword'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('createAccount.passwordsDoNotMatch'));
      return;
    }
    setError('');
    setLoading(true);
    try {
      await createNewAccount(password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-card">
      <h1 style={{color: 'var(--color-text)', fontSize: 'var(--font-xxl)'}}>
        {t('createAccount.title')}
      </h1>
      <p className="subtitle">
        {t('createAccount.description')}
      </p>

      <label htmlFor="pw">{t('createAccount.passwordLabel')}</label>
      <input
        id="pw"
        type="password"
        value={password}
        onChange={e => setPassword(e.target.value)}
        placeholder={t('createAccount.passwordPlaceholder')}
        autoFocus
      />

      <label htmlFor="pw2">{t('createAccount.confirmPasswordLabel')}</label>
      <input
        id="pw2"
        type="password"
        value={confirmPassword}
        onChange={e => setConfirmPassword(e.target.value)}
        placeholder={t('createAccount.confirmPasswordPlaceholder')}
      />

      {accountId && (
        <div className="preview-box">
          <div className="preview-label">{t('createAccount.accountIdLabel')}</div>
          <div className="preview-value">{accountId}</div>
        </div>
      )}

      {error && <div className="error">{error}</div>}

      <button
        className="btn"
        onClick={handleCreate}
        disabled={loading}>
        {loading ? t('createAccount.creating') : t('createAccount.createButton')}
      </button>

      <button className="btn-ghost" onClick={() => navigate('/login')}>
        {t('createAccount.backToLogin')}
      </button>
    </div>
  );
}
