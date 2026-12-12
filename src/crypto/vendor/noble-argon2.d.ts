// Types for the vendored @noble/hashes argon2 copy (see noble-argon2.js);
// only what src/crypto/kdf.ts uses.
export interface ArgonOpts {
  t: number;
  m: number;
  p: number;
  dkLen?: number;
  version?: number;
  key?: Uint8Array;
  personalization?: Uint8Array;
  maxmem?: number;
  onProgress?: (progress: number) => void;
  asyncTick?: number;
}

export function argon2idAsync(
  password: Uint8Array | string,
  salt: Uint8Array | string,
  opts: ArgonOpts,
): Promise<Uint8Array>;
