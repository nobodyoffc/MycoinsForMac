import type {JSX} from 'react';
import {useEffect} from 'react';
import {NavLink, Outlet, useLocation, useNavigate} from 'react-router-dom';
import {CoinsIcon, SwapIcon, SettingsIcon} from '../components/TabIcons';
import {FloatingAvatar} from '../components/FloatingAvatar';
import {ApiPaymentHandler} from '../components/ApiPaymentHandler';
import {BackupReminder} from '../components/BackupReminder';
import {SwapTracker} from '../components/SwapTracker';
import {APP_VERSION_LABEL} from '../utils/version';
import {useT} from '../i18n';
import {invoke} from '@tauri-apps/api/core';
import {useAccountStore} from '../store/account-store';
import {useWalletStore} from '../store/wallet-store';

// /keys is reached from the FID badge rather than the sidebar, so it keeps the
// back button.
const ROOT_ROUTES = new Set(['/dashboard', '/swaps', '/settings']);

interface NavItem {
  to: string;
  labelKey: string;
  icon: JSX.Element;
}

const NAV_ITEMS: NavItem[] = [
  {to: '/dashboard', labelKey: 'nav.tabCoins', icon: <CoinsIcon size={18} />},
  {to: '/swaps', labelKey: 'nav.tabSwap', icon: <SwapIcon size={18} />},
  {to: '/settings', labelKey: 'nav.tabSettings', icon: <SettingsIcon size={18} />},
];

export function MainShell() {
  const t = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const showBack = !ROOT_ROUTES.has(location.pathname);
  const logout = useAccountStore(s => s.logout);
  const clearWallet = useWalletStore(s => s.clearWallet);

  // Logs out first, as Settings' Logout does, then ends the app.
  const quit = () => {
    clearWallet();
    logout();
    invoke('quit_app').catch(() => undefined);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === '[' && showBack) {
        e.preventDefault();
        navigate(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, showBack]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-top" data-tauri-drag-region />
        <nav className="sidebar-nav">
          {NAV_ITEMS.map(item => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({isActive}) =>
                `sidebar-item${isActive ? ' active' : ''}`
              }>
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </NavLink>
          ))}
        </nav>
        <button className="sidebar-item sidebar-quit" onClick={quit} title={t('nav.quit')}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 3v9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path
              d="M6.3 6.8a8 8 0 1 0 11.4 0"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          <span>{t('nav.quit')}</span>
        </button>
        <div className="sidebar-bottom">MyCoins {APP_VERSION_LABEL}</div>
      </aside>
      <main className="main-content">
        <div className="main-titlebar" data-tauri-drag-region />
        <div className="main-scroll">
          <Outlet />
        </div>
        <FloatingAvatar />
        <ApiPaymentHandler />
        <BackupReminder />
        <SwapTracker />
        {showBack && (
          <button
            className="back-fab"
            title={`${t('common.back')} (⌘[)`}
            onClick={() => navigate(-1)}
            aria-label={t('common.back')}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <path
                d="M15 18l-6-6 6-6"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </main>
    </div>
  );
}
