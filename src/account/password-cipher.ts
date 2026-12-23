/**
 * Read a prikey cipher copied from a Freer, Safe or MyCoins backup page.
 *
 * The cipher is a CryptoDataStr JSON of type "Password":
 *   {"type":"Password","alg":"AesGcm256@No1_NrC7","kdf":"Argon2id@No1_NrC7",
 *    "cipher":"<Base64>","iv":"<12-byte hex>"}
 *
 * The AES-256-GCM key comes from the password by the cipher's `kdf`:
 *  - "Argon2id@No1_NrC7": Argon2id (t=3, 64 MiB, p=1) of the UTF-8 password,
 *    salted with the IV. What Freer's backup page makes now.
 *  - "Sha256Iv@No1_NrC7", or no `kdf`: sha256(sha256(password) || iv). Older
 *    Freer ciphers and MyCoins' own.
 *
 * Safe's Export/Backup Keys text is read too: a password hint, a header and one
 * object per key, one after another, each key holding the cipher as a Base64
 * bundle (fc_ajdk CryptoDataByte.toBundle):
 *   {"label":"…","prikeyCipher":"<Base64>","saveTime":"…","id":"<FID>"}
 *   bundle = alg (6) | type (1) | kdf id (1, type 4 only) | iv (12) | cipher+tag
 *
 * What's inside is the 32-byte prikey, or, when Freer's Base58 box was ticked,
 * the WIF text (hex text is accepted too).
 */
import {sha256} from '../crypto/hash';
import {utf8ToBytes, hexToBytes} from '../crypto/encoding';
import {argon2id} from '../crypto/kdf';
import {gcm} from '@noble/ciphers/aes.js';
import {isValidPrivateKey, privateKeyFromHex, privateKeyFromWIF} from '../crypto/keys';

export const KDF_ARGON2ID = 'Argon2id@No1_NrC7';
export const KDF_SHA256_IV = 'Sha256Iv@No1_NrC7';
const ALG_AES_GCM = 'AesGcm256@No1_NrC7';

export interface PasswordCipher {
  /** null when the cipher doesn't say (an old bundle): both are tried. */
  kdf: typeof KDF_ARGON2ID | typeof KDF_SHA256_IV | null;
  ivHex: string;
  cipherHex: string;
  /** The FID a Safe export says the key has. */
  fid?: string;
}

function base64ToHex(b64: string): string {
  const binary = atob(b64.replace(/\s+/g, ''));
  let hex = '';
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex;
}

// Bundle prefixes of AesGcm256@No1_NrC7: its protocol PID's first 6 bytes, and
// the older sequential id.
const BUNDLE_ALG_AES_GCM = ['76f7b226a8b3', '000000000003'];
const BUNDLE_TYPE_PASSWORD = 3;
const BUNDLE_TYPE_PASSWORD_WITH_KDF = 4;
const IV_HEX_LENGTH = 24;
const TAG_HEX_LENGTH = 32;

/** Read a Password bundle, as Safe writes into `prikeyCipher`. */
function parseBundle(b64: string): PasswordCipher {
  let hex: string;
  try {
    hex = base64ToHex(b64);
  } catch {
    throw new Error('Invalid cipher: prikeyCipher is not Base64');
  }
  if (!BUNDLE_ALG_AES_GCM.includes(hex.slice(0, 12))) {
    throw new Error('Unsupported cipher algorithm in prikeyCipher');
  }
  const type = parseInt(hex.slice(12, 14), 16);
  let offset = 14;
  let kdf: PasswordCipher['kdf'] = null;
  if (type === BUNDLE_TYPE_PASSWORD_WITH_KDF) {
    const kdfId = hex.slice(14, 16);
    if (kdfId === '01') kdf = KDF_SHA256_IV;
    else if (kdfId === '02') kdf = KDF_ARGON2ID;
    else throw new Error(`Unsupported key derivation "${kdfId}"`);
    offset = 16;
  } else if (type !== BUNDLE_TYPE_PASSWORD) {
    throw new Error('Unsupported cipher type: only a password cipher can be opened here');
  }
  const ivHex = hex.slice(offset, offset + IV_HEX_LENGTH);
  const cipherHex = hex.slice(offset + IV_HEX_LENGTH);
  if (cipherHex.length <= TAG_HEX_LENGTH) {
    throw new Error('Invalid cipher: prikeyCipher is cut short');
  }
  return {kdf, ivHex, cipherHex};
}

/** The JSON objects written one after another in `text`. */
function splitJsonObjects(text: string): any[] {
  const objects: any[] = [];
  let depth = 0;
  let start = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = depth > 0;
    } else if (c === '{') {
      if (depth++ === 0) start = i;
    } else if (c === '}' && depth > 0 && --depth === 0) {
      try {
        objects.push(JSON.parse(text.slice(start, i + 1)));
      } catch {
        throw new Error('Invalid JSON format');
      }
    }
  }
  if (depth > 0 || objects.length === 0) throw new Error('Invalid JSON format');
  return objects;
}

/** Parse the text and check it's a kind this app can open. Fast: no key derivation. */
export function parsePasswordCipher(cipherJson: string): PasswordCipher {
  const objects = splitJsonObjects(cipherJson);
  const safeKeys = objects.filter(o => typeof o.prikeyCipher === 'string');
  if (safeKeys.length > 1) {
    throw new Error(`This backup holds ${safeKeys.length} keys. Paste one key's {…} at a time`);
  }
  if (safeKeys.length === 1) {
    const {prikeyCipher, id} = safeKeys[0];
    return {...parseBundle(prikeyCipher), fid: typeof id === 'string' ? id : undefined};
  }
  if (objects.length > 1) {
    throw new Error('Invalid cipher: no prikeyCipher found');
  }
  const parsed = objects[0];
  if (!parsed || typeof parsed.iv !== 'string' || typeof parsed.cipher !== 'string') {
    throw new Error('Invalid cipher: missing iv or cipher');
  }
  if (parsed.type && parsed.type !== 'Password') {
    throw new Error(`Unsupported cipher type "${parsed.type}": only a password cipher can be opened here`);
  }
  if (parsed.alg && parsed.alg !== ALG_AES_GCM) {
    throw new Error(`Unsupported cipher algorithm "${parsed.alg}"`);
  }
  const kdf = parsed.kdf ?? KDF_SHA256_IV;
  if (kdf !== KDF_ARGON2ID && kdf !== KDF_SHA256_IV) {
    throw new Error(`Unsupported key derivation "${kdf}"`);
  }
  return {kdf, ivHex: parsed.iv, cipherHex: base64ToHex(parsed.cipher)};
}

/** The bytes inside: the raw prikey, or its WIF/hex text. */
function prikeyFromPlain(plain: Uint8Array): Uint8Array {
  if (plain.length === 32) {
    if (!isValidPrivateKey(plain)) throw new Error('Decrypted key is not a valid prikey');
    return plain;
  }
  const text = String.fromCharCode(...plain).trim();
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(text)) return privateKeyFromHex(text);
  if (/^[1-9A-HJ-NP-Za-km-z]{51,52}$/.test(text)) return privateKeyFromWIF(text).key;
  throw new Error('Decrypted key has invalid length');
}

/**
 * Decrypt to the prikey. Argon2id takes seconds in JavaScript; `onProgress`
 * reports 0..1 while it runs.
 */
export async function decryptPrikeyCipher(
  cipher: PasswordCipher,
  password: string,
  onProgress?: (progress: number) => void,
): Promise<Uint8Array> {
  const iv = hexToBytes(cipher.ivHex);
  const pw = utf8ToBytes(password);
  const data = hexToBytes(cipher.cipherHex);
  // An unnamed kdf: the fast one first.
  const kdfs = cipher.kdf ? [cipher.kdf] : [KDF_SHA256_IV, KDF_ARGON2ID];
  let plain: Uint8Array | null = null;
  for (const kdf of kdfs) {
    // The AES key itself, used as is.
    const aesKey =
      kdf === KDF_ARGON2ID
        ? await argon2id(pw, iv, onProgress)
        : sha256(new Uint8Array([...sha256(pw), ...iv]));
    try {
      plain = gcm(aesKey, iv).decrypt(data);
      break;
    } catch {
      // Wrong key: try the next kdf, if any.
    }
  }
  if (!plain) {
    throw new Error('Decryption failed — wrong password or corrupted cipher');
  }
  return prikeyFromPlain(plain);
}
