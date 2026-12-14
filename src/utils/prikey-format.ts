// Tell which kind of prikey text the user pasted into the Add Key "Import Key"
// field, so one field takes a hex prikey, a WIF prikey or a key cipher JSON.
// The three never overlap: a cipher is a JSON object, hex is 64 hex digits, and
// a WIF is 51–52 Base58 characters (Base58 has no 0, so hex can't pass for it).

export type PrikeyFormat = 'hex' | 'wif' | 'cipher';

const HEX_RE = /^(0x)?[0-9a-fA-F]{64}$/;
const WIF_RE = /^[1-9A-HJ-NP-Za-km-z]{51,52}$/;

/** The format of `input`, or null when it is none of them (yet). */
export function detectPrikeyFormat(input: string): PrikeyFormat | null {
  const s = input.trim();
  if (s.startsWith('{')) {
    return 'cipher';
  }
  if (HEX_RE.test(s)) {
    return 'hex';
  }
  if (WIF_RE.test(s)) {
    return 'wif';
  }
  return null;
}
