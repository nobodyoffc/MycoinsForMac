import {useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {useAccountStore} from '../store/account-store';
import {useT} from '../i18n';

export function LoginScreen() {
  const t = useT();
  const navigate = useNavigate();
  const login = useAccountStore(s => s.login);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async () => {
    if (!password.trim()) {
      setError(t('login.enterPassword'));
      return;
    }
    setError('');
    setLoading(true);
    try {
      const success = await login(password);
      if (!success) {
        const ok = window.confirm(t('login.noAccountFound'));
        if (ok) {
          navigate('/create-account', {state: {password}});
        }
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') handleLogin();
  };

  return (
    <div className="auth-card">
      <h1>MyCoins</h1>
      <p className="subtitle">{t('login.subtitle')}</p>

      <label htmlFor="pw">{t('login.password')}</label>
      <input
        id="pw"
        type="password"
        value={password}
        onChange={e => setPassword(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t('login.passwordPlaceholder')}
        autoFocus
      />

      {error && <div className="error">{error}</div>}

      <button
        className="btn"
        onClick={handleLogin}
        disabled={loading}>
        {loading ? t('login.unlocking') : t('login.login')}
      </button>

      <button
        className="btn-ghost"
        onClick={() => navigate('/create-account')}>
        {t('login.createNewAccount')}
      </button>
    </div>
  );
}
