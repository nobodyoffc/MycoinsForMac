import {useEffect, useState} from 'react';
import {useAccountStore} from '../store/account-store';
import {useSettingsStore} from '../store/settings-store';
import {useWalletStore} from '../store/wallet-store';
import {CoinType} from '../coins/types';
import {coinColor} from '../utils/format';
import {bytesToHex} from '../crypto/encoding';
import {Avatar} from '../components/Avatar';
import {BackupPrikeyDialog} from '../components/BackupPrikeyDialog';
import {BlockCypherAPI} from '../api/providers/blockcypher';
import {BlockchairAPI} from '../api/providers/blockchair';
import {BlockbookAPI} from '../api/providers/blockbook';
import {EthereumAPI, EthHistoryProvider, resolveEthHistory, PUBLICNODE_RPC_URL, DRPC_RPC_URL} from '../api/providers/ethereum';
import {setProvider, reinitializeFchProviders} from '../api/api-registry';
import {APP_VERSION_LABEL} from '../utils/version';
import {useT, useI18nStore, LangSetting} from '../i18n';
import {openUrl} from '@tauri-apps/plugin-opener';
import {appConfirm} from '../components/AppDialog';
import {KeyQuotaLine, FchCreditLine} from '../components/KeyQuotaLine';

const LANGUAGE_OPTIONS: {value: LangSetting; labelKey: string}[] = [
  {value: 'system', labelKey: 'settings.langSystem'},
  {value: 'en', labelKey: 'settings.langEnglish'},
  {value: 'zh', labelKey: 'settings.langChinese'},
];

interface Preset {
  key: string;
  label: string;
  url: string;
  provider: 'blockcypher' | 'blockchair' | 'blockbook' | 'ethereum' | 'fch';
  showApiKey: boolean;
  default?: boolean;
}

interface ApiGroup {
  key: string;
  label: string;
  coins: CoinType[];
  color: string;
  descKey: string;
  presets: Preset[];
}

const API_GROUPS: ApiGroup[] = [
  {
    key: 'fch',
    label: 'FCH (Freecash)',
    coins: [CoinType.FCH],
    color: coinColor(CoinType.FCH),
    descKey: 'settings.descFch',
    presets: [
      {key: 'fch_default', label: 'Freecash APIP', url: 'https://freecash.info/APIP', provider: 'fch', showApiKey: false, default: true},
      {key: 'custom', label: 'Custom URL…', url: '', provider: 'fch', showApiKey: false},
    ],
  },
  {
    key: 'btc',
    label: 'BTC (Bitcoin)',
    coins: [CoinType.BTC],
    color: coinColor(CoinType.BTC),
    descKey: 'settings.descBtc',
    presets: [
      {key: 'blockcypher', label: 'BlockCypher', url: 'https://api.blockcypher.com/v1', provider: 'blockcypher', showApiKey: true, default: true},
      {key: 'blockchair', label: 'Blockchair', url: 'https://api.blockchair.com', provider: 'blockchair', showApiKey: true},
      {key: 'custom', label: 'Custom URL…', url: '', provider: 'blockcypher', showApiKey: true},
    ],
  },
  {
    key: 'doge',
    label: 'DOGE (Dogecoin)',
    coins: [CoinType.DOGE],
    color: coinColor(CoinType.DOGE),
    descKey: 'settings.descDoge',
    presets: [
      {key: 'blockcypher', label: 'BlockCypher', url: 'https://api.blockcypher.com/v1', provider: 'blockcypher', showApiKey: true, default: true},
      {key: 'blockchair', label: 'Blockchair', url: 'https://api.blockchair.com', provider: 'blockchair', showApiKey: true},
      {key: 'custom', label: 'Custom URL…', url: '', provider: 'blockcypher', showApiKey: true},
    ],
  },
  {
    key: 'bch',
    label: 'BCH (Bitcoin Cash)',
    coins: [CoinType.BCH],
    color: coinColor(CoinType.BCH),
    descKey: 'settings.descBch',
    presets: [
      {key: 'blockbook', label: 'BCH Block Explorer (Blockbook)', url: 'https://bchblockexplorer.com', provider: 'blockbook', showApiKey: false, default: true},
      {key: 'blockchair', label: 'Blockchair', url: 'https://api.blockchair.com', provider: 'blockchair', showApiKey: true},
      {key: 'custom', label: 'Custom URL…', url: '', provider: 'blockbook', showApiKey: false},
    ],
  },
  {
    key: 'eth',
    label: 'ETH, USDT & USDC',
    coins: [CoinType.ETH, CoinType.USDT, CoinType.USDC],
    color: coinColor(CoinType.ETH),
    descKey: 'settings.descEth',
    presets: [
      // RPC node: balances, nonce, gas and broadcast. It can't list past
      // transactions — history comes from Routescan, or Etherscan with a key (see below).
      // Ankr was dropped: its public endpoint now requires a key in the URL
      // (use Custom URL with https://rpc.ankr.com/eth/<key> instead).
      // PublicNode and dRPC are free and keyless, and each is the other's backup.
      {key: 'publicnode', label: 'PublicNode', url: PUBLICNODE_RPC_URL, provider: 'ethereum', showApiKey: false, default: true},
      {key: 'drpc', label: 'dRPC', url: DRPC_RPC_URL, provider: 'ethereum', showApiKey: false},
      {key: 'custom', label: 'Custom URL…', url: '', provider: 'ethereum', showApiKey: false},
    ],
  },
];

// Transaction history for the ETH group (ETH, USDT, USDC). Its API key is
// stored as the ETH endpoint's apiKey.
const ROUTESCAN_SITE = 'https://routescan.io';
// Where ETH, USDT and USDC history comes from; saved as apiProviderTypes.ethHistory.
const ETH_HISTORY_OPTIONS: {key: EthHistoryProvider; label: string; host: string}[] = [
  {key: 'routescan', label: 'Routescan', host: 'api.routescan.io'},
  {key: 'etherscan', label: 'Etherscan', host: 'api.etherscan.io'},
];
const ETHERSCAN_KEY_PAGE = 'https://etherscan.io/myapikey';

function getDefaultPresetKey(group: ApiGroup): string {
  return group.presets.find(p => p.default)?.key || group.presets[0].key;
}

interface GroupState {
  url: string;
  apiKey: string;
}

export function SettingsScreen() {
  const t = useT();
  const langSetting = useI18nStore(s => s.setting);
  const setLanguage = useI18nStore(s => s.setLanguage);
  const currentAccount = useAccountStore(s => s.currentAccount);
  const keys = useAccountStore(s => s.keys);
  const activeKeyId = useAccountStore(s => s.activeKeyId);
  const logout = useAccountStore(s => s.logout);
  const apiEndpoints = useSettingsStore(s => s.apiEndpoints);
  const apiProviderTypes = useSettingsStore(s => s.apiProviderTypes);
  const customApiUrl = useSettingsStore(s => s.customApiUrl);
  const autoLockMinutes = useSettingsStore(s => s.autoLockMinutes);
  const setApiEndpoint = useSettingsStore(s => s.setApiEndpoint);
  const setApiProviderType = useSettingsStore(s => s.setApiProviderType);
  const setCustomApiUrl = useSettingsStore(s => s.setCustomApiUrl);
  const setAutoLockMinutes = useSettingsStore(s => s.setAutoLockMinutes);
  const clearWallet = useWalletStore(s => s.clearWallet);

  const [backupKeyId, setBackupKeyId] = useState<string | null>(null);

  const [groups, setGroups] = useState<Record<string, GroupState>>({});
  const [selectedPresets, setSelectedPresets] = useState<Record<string, string>>({});
  const [savedStatus, setSavedStatus] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<Record<string, string>>({});
  const [ethHistory, setEthHistory] = useState<EthHistoryProvider>('routescan');

  useEffect(() => {
    const initial: Record<string, GroupState> = {};
    const initialPresets: Record<string, string> = {};
    for (const group of API_GROUPS) {
      const firstCoin = group.coins[0];
      const endpoint = apiEndpoints[firstCoin];
      const savedPreset = apiProviderTypes[group.key];
      // A preset saved by an older version may no longer exist (e.g. Ankr).
      const presetKey =
        savedPreset && group.presets.some(p => p.key === savedPreset)
          ? savedPreset
          : getDefaultPresetKey(group);
      const preset = group.presets.find(p => p.key === presetKey);
      initialPresets[group.key] = presetKey;
      initial[group.key] = {
        url:
          presetKey === 'custom'
            ? group.key === 'fch'
              ? customApiUrl || endpoint?.baseUrl || ''
              : endpoint?.baseUrl || ''
            : preset?.url || '',
        apiKey: endpoint?.apiKey || '',
      };
    }
    setGroups(initial);
    setSelectedPresets(initialPresets);
    setEthHistory(resolveEthHistory(apiProviderTypes.ethHistory, apiEndpoints[CoinType.ETH]?.apiKey));
  }, [apiEndpoints, apiProviderTypes, customApiUrl]);

  const updateGroup = (key: string, field: 'url' | 'apiKey', value: string) => {
    setGroups(prev => ({...prev, [key]: {...prev[key], [field]: value}}));
  };

  const handlePresetChange = (group: ApiGroup, presetKey: string) => {
    setSelectedPresets(prev => ({...prev, [group.key]: presetKey}));
    if (presetKey !== 'custom') {
      const preset = group.presets.find(p => p.key === presetKey);
      if (preset) updateGroup(group.key, 'url', preset.url);
    }
  };

  const handleSaveGroup = (group: ApiGroup) => {
    const state = groups[group.key];
    if (!state) return;

    const presetKey = selectedPresets[group.key] || getDefaultPresetKey(group);
    const preset = group.presets.find(p => p.key === presetKey);
    const url = presetKey === 'custom' ? state.url.trim() : preset?.url || state.url.trim();
    const apiKey = state.apiKey.trim() || undefined;
    const providerType = preset?.provider || 'blockcypher';

    if (group.key === 'eth' && ethHistory === 'etherscan' && !apiKey) {
      setSaveError(prev => ({...prev, [group.key]: t('settings.etherscanKeyRequired')}));
      return;
    }
    setSaveError(prev => {
      const next = {...prev};
      delete next[group.key];
      return next;
    });

    for (const coin of group.coins) {
      setApiEndpoint(coin, {baseUrl: url, apiKey});
    }
    setApiProviderType(group.key, presetKey);

    if (group.key === 'fch') {
      // Only persist customApiUrl for the custom preset; otherwise it would
      // shadow a later preset selection at startup (see App.tsx URL resolution).
      if (presetKey === 'custom') setCustomApiUrl(url);
      // Rebuild the live FCH providers so the new URL takes effect immediately
      // (instead of only after an app restart).
      const activeKey = keys.find(k => k.id === activeKeyId);
      const privHex = activeKey?.privateKey
        ? bytesToHex(activeKey.privateKey)
        : undefined;
      const fid = activeKey?.addresses[CoinType.FCH] || activeKey?.id;
      void reinitializeFchProviders(url, privHex, fid);
    }

    if (group.key === 'btc' || group.key === 'doge' || group.key === 'bch') {
      for (const coin of group.coins) {
        if (providerType === 'blockchair') {
          setProvider(coin, new BlockchairAPI(coin, {baseUrl: url, apiKey}));
        } else if (providerType === 'blockbook') {
          setProvider(coin, new BlockbookAPI(coin, {baseUrl: url, apiKey}));
        } else {
          setProvider(coin, new BlockCypherAPI(coin, {baseUrl: url, apiKey}));
        }
      }
    }

    if (group.key === 'eth') {
      setApiProviderType('ethHistory', ethHistory);
      for (const coin of group.coins) {
        setProvider(coin, new EthereumAPI(coin, {baseUrl: url, apiKey, history: ethHistory}));
      }
    }

    setSavedStatus(prev => ({...prev, [group.key]: `${t('common.saved')} ✓`}));
    setTimeout(() => {
      setSavedStatus(prev => {
        const next = {...prev};
        delete next[group.key];
        return next;
      });
    }, 2000);
  };

  const handleLogout = async () => {
    if (await appConfirm(t('settings.logoutConfirm'))) {
      clearWallet();
      logout();
    }
  };

  const backupEligibleKeys = keys.filter(k => !k.isWatchOnly && k.privateKey);

  return (
    <div>
      <h1 className="page-title">{t('settings.title')}</h1>

      <div className="settings-section">
        <div className="section-title" style={{marginTop: 0}}>{t('settings.account')}</div>
        <div className="info-row">
          <span className="label">{t('settings.accountId')}</span>
          <span className="value">{currentAccount?.id || '-'}</span>
        </div>
      </div>

      <div className="settings-section">
        <div className="section-title" style={{marginTop: 0}}>{t('settings.language')}</div>
        <div className="info-row">
          <div className="lang-desc">{t('settings.languageDescMac')}</div>
          <div className="lang-toggle" role="radiogroup">
            {LANGUAGE_OPTIONS.map(opt => (
              <button
                key={opt.value}
                role="radio"
                aria-checked={langSetting === opt.value}
                className={`lang-btn${langSetting === opt.value ? ' active' : ''}`}
                onClick={() => setLanguage(opt.value)}>
                {t(opt.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="section-title" style={{marginTop: 0}}>{t('settings.security')}</div>
        <div className="info-row">
          <div>
            <div className="label">{t('settings.autoLock')}</div>
            <div
              style={{
                fontSize: 'var(--font-xs)',
                color: 'var(--color-text-secondary)',
                marginTop: 2,
              }}>
              {t('settings.autoLockDesc')}
            </div>
          </div>
          <select
            value={autoLockMinutes}
            onChange={e => setAutoLockMinutes(Number(e.target.value))}
            style={{
              background: 'var(--color-background)',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
              padding: '6px 10px',
              fontSize: 'var(--font-sm)',
              color: 'var(--color-text)',
              outline: 'none',
              cursor: 'pointer',
            }}>
            <option value={0}>{t('settings.lockNever')}</option>
            <option value={1}>{t('settings.lockMinute')}</option>
            <option value={5}>{t('settings.lockMinutes', {n: 5})}</option>
            <option value={15}>{t('settings.lockMinutes', {n: 15})}</option>
            <option value={30}>{t('settings.lockMinutes', {n: 30})}</option>
            <option value={60}>{t('settings.lockHour')}</option>
          </select>
        </div>
      </div>

      <div className="settings-section">
        <div className="section-title" style={{marginTop: 0}}>{t('settings.backupTitle')}</div>
        <p style={{color: 'var(--color-text-secondary)', fontSize: 'var(--font-sm)', margin: '0 0 var(--space-md) 0'}}>
          {t('settings.backupPickDesc')}
        </p>

        {backupEligibleKeys.length === 0 ? (
          <div className="empty-state" style={{padding: 'var(--space-md) 0'}}>
            {t('settings.noBackupKeys')}
          </div>
        ) : (
          <div className="fid-grid">
            {backupEligibleKeys.map(k => (
              <button
                key={k.id}
                className="fid-tile"
                onClick={() => setBackupKeyId(k.id)}>
                <Avatar address={k.id} size={40} />
                <span className="fid-tile-info">
                  <span className="fid-tile-id">
                    {k.id.slice(0, 6)}…{k.id.slice(-4)}
                  </span>
                  <span
                    className={`backup-badge${k.backedUp ? ' done' : ' pending'}`}>
                    {k.backedUp ? t('backup.badgeBackedUp') : t('backup.badgeNotBackedUp')}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="section-title" style={{marginTop: 0}}>{t('settings.apiEndpoints')}</div>
      <p style={{color: 'var(--color-text-secondary)', fontSize: 'var(--font-sm)', margin: '0 0 var(--space-md) 0'}}>
        {t('settings.apiEndpointsDesc')}
      </p>

      {API_GROUPS.map(group => {
        const state = groups[group.key] || {url: '', apiKey: ''};
        const presetKey = selectedPresets[group.key] || getDefaultPresetKey(group);
        const activePreset = group.presets.find(p => p.key === presetKey);
        const isCustom = presetKey === 'custom';
        // Key usage is for the saved settings, and only while that's what's picked.
        const savedEndpoint = apiEndpoints[group.coins[0]];
        const savedPresetKey = apiProviderTypes[group.key] || getDefaultPresetKey(group);
        const savedPreset = group.presets.find(p => p.key === savedPresetKey);
        const savedUrl = savedPresetKey === 'custom' ? savedEndpoint?.baseUrl || '' : savedPreset?.url || '';
        const quotaProvider =
          savedPresetKey === presetKey &&
          (savedPreset?.provider === 'blockcypher' || savedPreset?.provider === 'blockchair')
            ? savedPreset.provider
            : null;
        return (
          <div key={group.key} className="api-card">
            <div className="api-card-header">
              <div className="coin-dot" style={{background: group.color}} />
              <div className="api-card-title">{group.label}</div>
            </div>
            <div className="api-card-desc">{t(group.descKey)}</div>

            <label className="field-label">{t('settings.provider')}</label>
            <select
              value={presetKey}
              onChange={e => handlePresetChange(group, e.target.value)}>
              {group.presets.map(p => (
                <option key={p.key} value={p.key}>
                  {p.key === 'custom' ? t('settings.customUrl') : p.label}
                </option>
              ))}
            </select>

            {!isCustom && activePreset && (
              <div className="preset-url">{activePreset.url}</div>
            )}

            {isCustom && (
              <>
                <label className="field-label">{t('settings.apiUrl')}</label>
                <input
                  className="mono"
                  type="url"
                  value={state.url}
                  onChange={e => updateGroup(group.key, 'url', e.target.value)}
                  placeholder="https://..."
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
              </>
            )}

            {activePreset?.showApiKey && (
              <>
                <label className="field-label">
                  {t('settings.apiKeyOptional')}
                </label>
                <input
                  className="mono"
                  type="text"
                  value={state.apiKey}
                  onChange={e => updateGroup(group.key, 'apiKey', e.target.value)}
                  placeholder={t('settings.apiKeyPlaceholder')}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                />
                {quotaProvider && savedUrl ? (
                  <KeyQuotaLine provider={quotaProvider} apiKey={savedEndpoint?.apiKey} baseUrl={savedUrl} />
                ) : null}
              </>
            )}

            {group.key === 'fch' && <FchCreditLine />}

            {group.key === 'eth' && (
              <div className="api-subsection">
                <div className="api-subsection-title">{t('settings.etherscanTitle')}</div>
                <label className="field-label">{t('settings.historyProvider')}</label>
                <select
                  value={ethHistory}
                  onChange={e => setEthHistory(e.target.value as EthHistoryProvider)}>
                  {ETH_HISTORY_OPTIONS.map(o => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <div className="preset-url">
                  {ETH_HISTORY_OPTIONS.find(o => o.key === ethHistory)!.host}
                </div>
                {ethHistory === 'routescan' ? (
                  <div className="api-card-desc">
                    {t('settings.routescanHint')}{' '}
                    <a
                      href={ROUTESCAN_SITE}
                      onClick={e => {
                        e.preventDefault();
                        void openUrl(ROUTESCAN_SITE);
                      }}>
                      Powered by Routescan.io APIs
                    </a>
                  </div>
                ) : (
                  <>
                    <label className="field-label">{t('settings.etherscanKey')}</label>
                    <input
                      className="mono"
                      type="text"
                      value={state.apiKey}
                      onChange={e => updateGroup(group.key, 'apiKey', e.target.value)}
                      placeholder={t('settings.etherscanPlaceholder')}
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                    />
                    {resolveEthHistory(apiProviderTypes.ethHistory, savedEndpoint?.apiKey) === 'etherscan' && (
                      <KeyQuotaLine provider="etherscan" apiKey={savedEndpoint?.apiKey} baseUrl="" />
                    )}
                    <div className="api-card-desc">
                      {t('settings.etherscanHint')}{' '}
                      <a
                        href={ETHERSCAN_KEY_PAGE}
                        onClick={e => {
                          e.preventDefault();
                          void openUrl(ETHERSCAN_KEY_PAGE);
                        }}>
                        etherscan.io/myapikey
                      </a>
                    </div>
                  </>
                )}
              </div>
            )}

            <button
              className="save-btn"
              style={{background: group.color}}
              onClick={() => handleSaveGroup(group)}>
              {t('common.save')}
            </button>
            {savedStatus[group.key] && (
              <div className="inline-status ok">{savedStatus[group.key]}</div>
            )}
            {saveError[group.key] && (
              <div className="inline-status err">{saveError[group.key]}</div>
            )}
          </div>
        );
      })}

      <div className="settings-section" style={{marginTop: 'var(--space-xl)'}}>
        <div className="section-title" style={{marginTop: 0}}>{t('settings.about')}</div>
        <div className="info-row">
          <span className="label">{t('settings.app')}</span>
          <span className="value">MyCoins {APP_VERSION_LABEL}</span>
        </div>
      </div>

      <button className="logout-btn" onClick={handleLogout}>
        {t('settings.logout')}
      </button>
      {backupKeyId && (
        <BackupPrikeyDialog
          keyId={backupKeyId}
          onClose={() => setBackupKeyId(null)}
        />
      )}
    </div>
  );
}
