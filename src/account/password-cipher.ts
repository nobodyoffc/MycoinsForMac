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
  kdf: typeof KDF_ARGON2ID | typeof KDF_SHA256_IV;
  ivHex: string;
  cipherHex: string;
}

function base64ToHex(b64: string): string {
  const binary = atob(b64.replace(/\s+/g, ''));
  let hex = '';
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex;
}

/** Parse the JSON and check it's a kind this app can open. Fast: no key derivation. */
export function parsePasswordCipher(cipherJson: string): PasswordCipher {
  let parsed: any;
  try {
    parsed = JSON.parse(cipherJson);
  } catch {
    throw new Error('Invalid JSON format');
  }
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
  // The AES key itself, used as is.
  const aesKey =
    cipher.kdf === KDF_ARGON2ID
      ? await argon2id(pw, iv, onProgress)
      : sha256(new Uint8Array([...sha256(pw), ...iv]));
  let plain: Uint8Array;
  try {
    plain = gcm(aesKey, iv).decrypt(hexToBytes(cipher.cipherHex));
  } catch {
    throw new Error('Decryption failed — wrong password or corrupted cipher');
  }
  return prikeyFromPlain(plain);
}
