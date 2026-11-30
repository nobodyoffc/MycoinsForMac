import {create} from 'zustand';
import {resources} from './strings';

export type Lang = 'en' | 'zh';
export type LangSetting = 'system' | 'en' | 'zh';

// Stored in the webview's localStorage (persists across launches in Tauri) so
// the choice can be read synchronously and the first render is already in the
// right language.
const LANG_KEY = 'mycoins.language';

function getSystemLocale(): string {
  try {
    return navigator.languages?.[0] || navigator.language || 'en';
  } catch {
    return 'en';
  }
}

/** True when the given locale string denotes any variety of Chinese. */
function isChineseLocale(locale: string): boolean {
  return /(^|[-_])zh($|[-_])/i.test(locale) || /hans|hant/i.test(locale);
}

/** Resolve a stored preference into an actual active language. */
function resolveLang(setting: LangSetting): Lang {
  if (setting === 'system') {
    return isChineseLocale(getSystemLocale()) ? 'zh' : 'en';
  }
  return setting;
}

function readStoredSetting(): LangSetting {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === 'en' || stored === 'zh' || stored === 'system') {
      return stored;
    }
  } catch {
    // ignore
  }
  return 'system';
}

function lookup(lang: Lang, key: string): string | undefined {
  const parts = key.split('.');
  let node: any = resources[lang];
  for (const part of parts) {
    if (node == null || typeof node !== 'object') {
      return undefined;
    }
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

export type TParams = Record<string, string | number>;

/** Translate a dot-path key for a specific language (English fallback). */
export function translate(lang: Lang, key: string, params?: TParams): string {
  let str = lookup(lang, key);
  if (str == null) {
    str = lookup('en', key);
  }
  if (str == null) {
    return key;
  }
  if (params) {
    for (const name of Object.keys(params)) {
      str = str.replace(new RegExp(`\\{${name}\\}`, 'g'), String(params[name]));
    }
  }
  return str;
}

export type TFunc = (key: string, params?: TParams) => string;

interface I18nState {
  setting: LangSetting;
  lang: Lang;
  setLanguage: (setting: LangSetting) => void;
}

const initialSetting = readStoredSetting();

function applyDocumentLang(lang: Lang) {
  document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
}

applyDocumentLang(resolveLang(initialSetting));

export const useI18nStore = create<I18nState>(set => ({
  setting: initialSetting,
  lang: resolveLang(initialSetting),

  setLanguage: setting => {
    const lang = resolveLang(setting);
    set({setting, lang});
    applyDocumentLang(lang);
    try {
      localStorage.setItem(LANG_KEY, setting);
    } catch {
      // ignore
    }
  },
}));

// Follow OS language changes while "system" is selected.
window.addEventListener('languagechange', () => {
  const {setting} = useI18nStore.getState();
  if (setting === 'system') {
    const lang = resolveLang('system');
    useI18nStore.setState({lang});
    applyDocumentLang(lang);
  }
});

/** Reactive translator hook — components re-render when the language changes. */
export function useT(): TFunc {
  const lang = useI18nStore(s => s.lang);
  return (key, params) => translate(lang, key, params);
}

/** Non-reactive translator for use outside React components. */
export function getT(): TFunc {
  const lang = useI18nStore.getState().lang;
  return (key, params) => translate(lang, key, params);
}

/** BCP-47 tag for Intl/Date formatting in the active language. */
export function useLocaleTag(): string {
  const lang = useI18nStore(s => s.lang);
  return lang === 'zh' ? 'zh-CN' : 'en-US';
}
