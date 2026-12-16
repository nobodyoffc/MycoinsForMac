/**
 * Ask a provider how much of an API key's quota is used.
 *
 * Every call here is free: it doesn't count against the key's quota.
 *  - BlockCypher: GET {base}/tokens/{token}
 *  - Blockchair:  GET {base}/premium/stats?key={key}
 *  - Etherscan:   GET api.etherscan.io/v2/api?module=getapilimit&action=getapilimit
 */
import {fetchWithTimeout} from './http';

export type QuotaProvider = 'blockcypher' | 'blockchair' | 'etherscan';

export interface KeyQuota {
  used: number;
  limit: number | null;
  /** The period the limit counts over. */
  period: 'hour' | 'day' | null;
  /** When the count resets, e.g. "08:42:34" from now (Etherscan only). */
  resetsIn?: string;
  /** When the key stops working, e.g. "2027-03-01" (Blockchair only). */
  validUntil?: string;
}

/** The provider said the key isn't valid. */
export class InvalidKeyError extends Error {
  constructor() {
    super('Invalid API key');
    this.name = 'InvalidKeyError';
  }
}

/**
 * The request never got an answer: a timeout, a DNS failure or a refused
 * connection. Often the network blocks the host (a VPN helps), not the key.
 */
export class NetworkError extends Error {
  constructor(public readonly host: string) {
    super(`Couldn't reach ${host}`);
    this.name = 'NetworkError';
  }
}

function hostOf(url: string): string {
  const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(url);
  return m ? m[1] : url;
}

const ETHERSCAN_V2 = 'https://api.etherscan.io/v2/api';

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

async function getJson(url: string): Promise<{status: number; json: any}> {
  let resp: Response;
  try {
    resp = await fetchWithTimeout(url, {}, 10000);
  } catch {
    throw new NetworkError(hostOf(url));
  }
  let json: any = null;
  try {
    json = await resp.json();
  } catch {
    // Not JSON: handled by the caller as an unknown answer.
  }
  return {status: resp.status, json};
}

async function blockcypherQuota(baseUrl: string, token: string): Promise<KeyQuota> {
  const base = baseUrl.replace(/\/$/, '');
  const {status, json} = await getJson(`${base}/tokens/${encodeURIComponent(token)}`);
  if (status === 404 || status === 401 || (json?.error && !json?.limits)) {
    throw new InvalidKeyError();
  }
  const used = num(json?.hits?.['api/hour']) ?? 0;
  const limit = num(json?.limits?.['api/hour']);
  if (!json?.limits) throw new Error('Unexpected reply from BlockCypher');
  return {used, limit, period: 'hour'};
}

async function blockchairQuota(baseUrl: string, key: string): Promise<KeyQuota> {
  const base = baseUrl.replace(/\/$/, '');
  const {status, json} = await getJson(`${base}/premium/stats?key=${encodeURIComponent(key)}`);
  const code = num(json?.context?.code) ?? status;
  if (code === 402 || code === 401 || code === 403) throw new InvalidKeyError();
  const d = json?.data;
  if (!d || typeof d !== 'object') throw new Error('Unexpected reply from Blockchair');
  const validUntil = typeof d.valid_until === 'string' ? d.valid_until.split(' ')[0] : undefined;
  return {
    used: num(d.requests_today) ?? 0,
    limit: num(d.max_requests_per_day),
    period: 'day',
    validUntil,
  };
}

async function etherscanQuota(key: string): Promise<KeyQuota> {
  const url = `${ETHERSCAN_V2}?chainid=1&module=getapilimit&action=getapilimit&apikey=${encodeURIComponent(key)}`;
  const {json} = await getJson(url);
  const r = json?.result;
  if (json?.status !== '1' || !r || typeof r !== 'object') {
    const msg = typeof r === 'string' ? r : json?.message || '';
    if (/invalid api key/i.test(msg) || json?.agent_help?.code === 'API_KEY_INVALID') {
      throw new InvalidKeyError();
    }
    throw new Error(msg || 'Unexpected reply from Etherscan');
  }
  const interval = String(r.limitInterval || '').toLowerCase();
  return {
    used: num(r.creditsUsed) ?? 0,
    limit: num(r.creditLimit),
    period: interval === 'daily' ? 'day' : interval === 'hourly' ? 'hour' : null,
    resetsIn: typeof r.intervalExpiryTimespan === 'string' ? r.intervalExpiryTimespan : undefined,
  };
}

/** Throws InvalidKeyError when the provider rejects the key. */
export function fetchKeyQuota(
  provider: QuotaProvider,
  apiKey: string,
  baseUrl: string,
): Promise<KeyQuota> {
  const key = apiKey.trim();
  switch (provider) {
    case 'blockcypher':
      return blockcypherQuota(baseUrl, key);
    case 'blockchair':
      return blockchairQuota(baseUrl, key);
    case 'etherscan':
      return etherscanQuota(key);
  }
}
