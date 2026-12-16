import {create} from 'zustand';
import {
  Account,
  ARGON2ID_PARAMS,
  deriveAccountId,
  deriveArgon2idSymkey,
  deriveLegacySymkey,
  generateSalt,
} from '../account/account';
import {KdfParams, KeyEntry, KeystoreManager} from '../account/keystore';
import {KeyManager} from '../account/key-manager';
import {CoinType} from '../coins/types';
import {bytesToHex, hexToBytes} from '../crypto/encoding';
import {SecretKdf} from '../crypto/kdf';
import {getFCHCommonApi, getFCHLegacyApi} from '../api/api-registry';
import {useWalletStore} from './wallet-store';

// The key whose private key signs and decrypts FCH API calls (and pays for them).
// Mirrored into the store's `fchApiKeyId`, so screens can say whose API is in use.
let apiKeyId: string | null = null;

function setApiKeyId(id: string | null) {
  apiKeyId = id;
  useAccountStore.setState({fchApiKeyId: id});
}

/**
 * The key to talk to the FCH API with while `active` is selected. A key with a
 * private key uses its own. A watch-only key has none, so it borrows one from the
 * same account: the one already in use if it belongs to this account, else the
 * first. The API is asked about the watch-only address; only the session key differs.
 */
export function pickFchApiKey(active: KeyEntry | undefined | null, keys: KeyEntry[]): KeyEntry | null {
  if (active?.privateKey) return active;
  const current = keys.find(k => k.id === apiKeyId && k.privateKey);
  return current ?? keys.find(k => k.privateKey) ?? null;
}

function clearFchApiKeys() {
  setApiKeyId(null);
  try {
    getFCHCommonApi().clearClientKey();
    getFCHLegacyApi().clearClientKey();
  } catch {
    // API registry not set up yet: nothing to clear.
  }
}

async function applyFchApiKeyFor(active: KeyEntry | undefined | null, keys: KeyEntry[]) {
  const key = pickFchApiKey(active, keys);
  if (!key) {
    // An account of watch-only keys only: FCH can't be asked; its balance shows '!'.
    clearFchApiKeys();
    return;
  }
  if (key.id === apiKeyId) return;
  await setupFchApiKeys(key);
}

function freshArgon2idParams(): KdfParams {
  return {
    salt: bytesToHex(generateSalt()),
    m: ARGON2ID_PARAMS.memoryKiB,
    t: ARGON2ID_PARAMS.iterations,
    p: ARGON2ID_PARAMS.parallelism,
  };
}

async function setupFchApiKeys(key: KeyEntry) {
  try {
    const commonApi = getFCHCommonApi();
    if (key.privateKey) {
      setApiKeyId(key.id);
      const privHex = bytesToHex(key.privateKey);
      // Set the legacy client key first: it's local and must not depend on the
      // network call below succeeding (serviceSearch needs it).
      getFCHLegacyApi().setClientKey(privHex, key.addresses[CoinType.FCH] || '');
      // Timeout after 5 seconds — don't block login if FCH server is down
      await Promise.race([
        commonApi.init(privHex),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('FCH API timeout')), 5000),
        ),
      ]);
    }
  } catch (e: any) {
    console.warn('[setupFchApiKeys] FCH API not available:', e.message);
    // Login continues. The FCH APIs retry getService on their next request.
  }
}

interface AccountState {
  // Auth state
  isLoggedIn: boolean;
  currentAccount: Account | null;
  keyManager: KeyManager | null;
  keystoreManager: KeystoreManager | null;

  // Key state
  keys: KeyEntry[];
  activeKeyId: string | null;
  /** The key the FCH API is used with (a watch-only key borrows one); null if none can be. */
  fchApiKeyId: string | null;

  // Account list
  availableAccounts: string[]; // account IDs

  // Actions
  setKeystoreManager: (km: KeystoreManager) => void;
  login: (password: string) => Promise<boolean>;
  createNewAccount: (password: string) => Promise<void>;
  logout: () => void;
  refreshKeys: () => void;
  setActiveKey: (fchAddress: string) => void;
  addRandomKey: () => Promise<KeyEntry>;
  importKeyHex: (hex: string) => Promise<KeyEntry>;
  importKeyWIF: (wif: string) => Promise<KeyEntry>;
  importKeyFromSecret: (
    secret: string,
    kdf?: SecretKdf,
    onProgress?: (progress: number) => void,
  ) => Promise<KeyEntry>;
  importPublicKey: (pubKeyHex: string) => Promise<KeyEntry>;
  importKeyCipher: (
    cipherJson: string,
    password: string,
    onProgress?: (progress: number) => void,
  ) => Promise<KeyEntry>;
  importPrivateKeys: (privKeys: Uint8Array[]) => Promise<{added: KeyEntry[]; skipped: number}>;
  markKeyBackedUp: (fchAddress: string) => Promise<void>;
  removeKey: (fchAddress: string) => Promise<void>;
  loadAvailableAccounts: () => Promise<void>;
}

export const useAccountStore = create<AccountState>((set, get) => ({
  isLoggedIn: false,
  currentAccount: null,
  keyManager: null,
  keystoreManager: null,
  keys: [],
  activeKeyId: null,
  fchApiKeyId: null,
  availableAccounts: [],

  setKeystoreManager: (km: KeystoreManager) => {
    set({keystoreManager: km});
  },

  login: async (password: string) => {
    const {keystoreManager} = get();
    if (!keystoreManager) {
      throw new Error('KeystoreManager not initialized');
    }

    const accountId = deriveAccountId(password);
    const meta = await keystoreManager.readMeta(accountId);
    if (!meta) {
      return false;
    }

    let symkey: Uint8Array;
    let kdfParams: KdfParams;
    const needsMigration = meta.kdf === 'sha256-legacy';

    if (meta.kdf === 'argon2id' && meta.kdfParams) {
      symkey = await deriveArgon2idSymkey(
        password,
        hexToBytes(meta.kdfParams.salt),
      );
      kdfParams = meta.kdfParams;
    } else {
      symkey = deriveLegacySymkey(password);
      kdfParams = freshArgon2idParams();
    }

    const account: Account = {id: accountId, symkey};
    const keyManager = new KeyManager(keystoreManager);

    try {
      await keyManager.loadAccount(account, kdfParams);
    } catch (e) {
      console.warn('[login] decryption failed', e);
      return false;
    }

    if (needsMigration) {
      const newSymkey = await deriveArgon2idSymkey(
        password,
        hexToBytes(kdfParams.salt),
      );
      await keyManager.rewrapAndSave(newSymkey, kdfParams);
    }

    const keys = keyManager.listKeys();
    // Restore the key last used in the previous session (KeyManager loaded it from disk).
    const activeKey = keyManager.getActiveKey();
    const activeKeyId = activeKey?.id ?? null;

    // Never show (or keep fetching for) the previous account's wallet.
    useWalletStore.getState().clearWallet();
    // Set up FCH common API encryption keys BEFORE setting logged in
    clearFchApiKeys();
    await applyFchApiKeyFor(activeKey, keys);

    set({
      isLoggedIn: true,
      currentAccount: account,
      keyManager,
      keys,
      activeKeyId,
    });

    return true;
  },

  createNewAccount: async (password: string) => {
    const {keystoreManager} = get();
    if (!keystoreManager) {
      throw new Error('KeystoreManager not initialized');
    }

    const accountId = deriveAccountId(password);
    const kdfParams = freshArgon2idParams();
    const symkey = await deriveArgon2idSymkey(
      password,
      hexToBytes(kdfParams.salt),
    );
    const account: Account = {id: accountId, symkey};
    const keyManager = new KeyManager(keystoreManager);
    keyManager.attachAccount(account, kdfParams);

    // Auto-generate a first key
    const firstKey = await keyManager.addRandomKey();

    useWalletStore.getState().clearWallet();
    // Set up FCH common API encryption keys BEFORE setting logged in
    clearFchApiKeys();
    await applyFchApiKeyFor(firstKey, keyManager.listKeys());

    set({
      isLoggedIn: true,
      currentAccount: account,
      keyManager,
      keys: keyManager.listKeys(),
      activeKeyId: firstKey.id,
    });

    // Refresh account list
    get().loadAvailableAccounts();
  },

  logout: () => {
    const {keyManager} = get();
    if (keyManager) {
      keyManager.clear();
    }
    // The decrypted API key and the wallet go with the account.
    clearFchApiKeys();
    useWalletStore.getState().clearWallet();
    set({
      isLoggedIn: false,
      currentAccount: null,
      keyManager: null,
      keys: [],
      activeKeyId: null,
    });
  },

  refreshKeys: () => {
    const {keyManager} = get();
    if (keyManager) {
      set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    }
  },

  setActiveKey: (fchAddress: string) => {
    const {keyManager, keys} = get();
    if (keyManager) {
      // Persist the selection so it survives a relaunch (fire-and-forget).
      keyManager
        .setActiveKey(fchAddress)
        .catch(e => console.warn('[setActiveKey] failed to persist:', e?.message));
      set({activeKeyId: fchAddress});
      const key = keys.find(k => k.id === fchAddress);
      applyFchApiKeyFor(key, keys);
    }
  },

  addRandomKey: async () => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const entry = await keyManager.addRandomKey();
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return entry;
  },

  importKeyHex: async (hex: string) => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const entry = await keyManager.importKeyHex(hex);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return entry;
  },

  importKeyWIF: async (wif: string) => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const entry = await keyManager.importKeyWIF(wif);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return entry;
  },

  importKeyFromSecret: async (secret, kdf, onProgress) => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const entry = await keyManager.importKeyFromSecret(secret, kdf, onProgress);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return entry;
  },

  importPublicKey: async (pubKeyHex: string) => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const entry = await keyManager.importPublicKey(pubKeyHex);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return entry;
  },

  importKeyCipher: async (cipherJson, password, onProgress) => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const entry = await keyManager.importKeyCipher(cipherJson, password, onProgress);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return entry;
  },

  importPrivateKeys: async (privKeys: Uint8Array[]) => {
    const {keyManager} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    const result = await keyManager.importPrivateKeys(privKeys);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
    return result;
  },

  markKeyBackedUp: async (fchAddress: string) => {
    const {keyManager} = get();
    if (!keyManager) return;
    await keyManager.markBackedUp(fchAddress);
    set({keys: keyManager.listKeys()});
    if (!apiKeyId) {
      // The first key with a private key in a watch-only account switches FCH on.
      applyFchApiKeyFor(keyManager.getActiveKey(), keyManager.listKeys());
    }
  },

  removeKey: async (fchAddress: string) => {
    const {keyManager, keystoreManager, currentAccount} = get();
    if (!keyManager) {
      throw new Error('Not logged in');
    }
    await keyManager.removeKey(fchAddress);
    const keys = keyManager.listKeys();

    if (keys.length === 0 && keystoreManager && currentAccount) {
      // No keys left — delete the account and logout
      await keystoreManager.delete(currentAccount.id);
      keyManager.clear();
      clearFchApiKeys();
      useWalletStore.getState().clearWallet();
      set({
        isLoggedIn: false,
        currentAccount: null,
        keyManager: null,
        keys: [],
        activeKeyId: null,
      });
      // Refresh account list
      const accounts = await keystoreManager.listAccounts();
      set({availableAccounts: accounts});
    } else {
      const active = keyManager.getActiveKey();
      if (apiKeyId === fchAddress) {
        clearFchApiKeys();
      }
      await applyFchApiKeyFor(active, keys);
      set({keys, activeKeyId: active?.id || null});
    }
  },

  loadAvailableAccounts: async () => {
    const {keystoreManager} = get();
    if (keystoreManager) {
      const accounts = await keystoreManager.listAccounts();
      set({availableAccounts: accounts});
    }
  },
}));
