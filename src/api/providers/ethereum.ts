import {CoinAPI, APIConfig} from '../types';
import {CoinType, Transaction, GasEstimate} from '../../coins/types';
import {fetchWithTimeout} from '../http';
import {getT} from '../../i18n';
import {keccak256} from '../../crypto/hash';
import {bytesToHex, hexToBytes} from '../../crypto/encoding';

/**
 * Ethereum JSON-RPC + Etherscan API provider for ETH, USDT, USDC.
 * Uses the RPC node for balance/nonce/gas/broadcast, and Etherscan for
 * transaction history. When the RPC node can't be reached and the user has an
 * Etherscan key, the same RPC requests go through Etherscan instead.
 */

/** The RPC node couldn't be reached or gave no usable answer (not a node-side rejection). */
class RpcUnavailableError extends Error {}

const ERC20_CONTRACTS: Partial<Record<CoinType, string>> = {
  [CoinType.USDT]: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
  [CoinType.USDC]: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
};

/** Etherscan's error text from a {status, message, result} reply. */
function etherscanMessage(json: any): string {
  const r = json?.result;
  return typeof r === 'string' && r ? r : json?.message || 'unexpected reply';
}

// ERC-20 balanceOf(address) selector
const BALANCE_OF_SELECTOR = '0x70a08231';

export class EthereumAPI implements CoinAPI {
  private rpcUrl: string;
  private etherscanUrl: string;
  private etherscanApiKey: string;
  private coin: CoinType;
  private timeout: number;

  constructor(coin: CoinType, config?: Partial<APIConfig>) {
    this.coin = coin;
    this.rpcUrl = config?.baseUrl || 'https://ethereum-rpc.publicnode.com';
    // Etherscan V2 endpoint. The old V1 (`/api`) is deprecated and now rejects
    // every request with "deprecated V1 endpoint". V2 needs a `chainid` (added
    // in etherscanCall) and a valid API key — the keyless tier is gone.
    this.etherscanUrl = 'https://api.etherscan.io/v2/api';
    this.etherscanApiKey = config?.apiKey?.trim() || '';
    this.timeout = config?.timeout || 15000;
  }

  // --- JSON-RPC helper ---

  /**
   * Call the RPC node; if it's unreachable and an Etherscan key is set, send
   * the same request through Etherscan. A real answer from the node (e.g. a
   * rejected transaction) is returned or thrown as is, never retried.
   */
  private async rpcCall(method: string, params: any[]): Promise<any> {
    try {
      return await this.rpcDirect(method, params);
    } catch (e: any) {
      if (!(e instanceof RpcUnavailableError) || !this.etherscanApiKey) {
        throw e;
      }
      console.warn(`[EthereumAPI] RPC unavailable (${e.message}); using Etherscan for ${method}`);
      try {
        return await this.etherscanRpc(method, params);
      } catch (e2: any) {
        throw new Error(`${e.message}; Etherscan: ${e2.message}`);
      }
    }
  }

  private async rpcDirect(method: string, params: any[]): Promise<any> {
    let json: any;
    try {
      const resp = await fetchWithTimeout(
        this.rpcUrl,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            jsonrpc: '2.0',
            method,
            params,
            id: Date.now(),
          }),
        },
        this.timeout,
      );
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      json = await resp.json();
    } catch (e: any) {
      throw new RpcUnavailableError(`ETH RPC unavailable: ${e?.message || e}`);
    }
    if (json?.error) {
      // -32005: the node's rate limit; treat it like an outage.
      if (json.error.code === -32005) {
        throw new RpcUnavailableError(`ETH RPC rate-limited: ${json.error.message}`);
      }
      throw new Error(`ETH RPC error: ${json.error.message}`);
    }
    if (!json || !('result' in json)) {
      throw new RpcUnavailableError('ETH RPC unavailable: no result');
    }
    return json.result;
  }

  /** The RPC methods this provider uses, answered by Etherscan v2. Same return shape as the node. */
  private async etherscanRpc(method: string, params: any[]): Promise<any> {
    if (method === 'eth_getBalance') {
      // No proxy method; the account module returns a decimal string.
      const json = await this.etherscanCall({
        module: 'account',
        action: 'balance',
        address: params[0],
        tag: 'latest',
      });
      if (json.status !== '1') throw new Error(etherscanMessage(json));
      return '0x' + BigInt(json.result).toString(16);
    }

    let json: any;
    if (method === 'eth_sendRawTransaction') {
      // POST: a signed transaction can be too long for a URL.
      json = await this.etherscanPost(
        {module: 'proxy', action: method},
        {hex: params[0]},
      );
    } else if (method === 'eth_call') {
      json = await this.etherscanCall({
        module: 'proxy',
        action: method,
        to: params[0].to,
        data: params[0].data,
        tag: 'latest',
      });
    } else if (method === 'eth_getTransactionCount') {
      json = await this.etherscanCall({
        module: 'proxy',
        action: method,
        address: params[0],
        tag: 'latest',
      });
    } else if (method === 'eth_gasPrice') {
      json = await this.etherscanCall({module: 'proxy', action: method});
    } else {
      throw new Error(`no Etherscan equivalent for ${method}`);
    }

    if (json?.error) {
      // The node already got this transaction before it went silent: it's sent.
      if (
        method === 'eth_sendRawTransaction' &&
        /already known|known transaction/i.test(json.error.message || '')
      ) {
        return '0x' + bytesToHex(keccak256(hexToBytes(params[0].replace(/^0x/, ''))));
      }
      throw new Error(json.error.message);
    }
    if (json?.result === undefined || json.status === '0') {
      throw new Error(etherscanMessage(json));
    }
    return json.result;
  }

  // --- Etherscan helper ---

  private async etherscanCall(params: Record<string, string>): Promise<any> {
    // V2 routes all chains through one host, selected by chainid (1 = mainnet).
    const allParams: Record<string, string> = {chainid: '1', ...params};
    const qs = Object.entries(allParams)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    let url = `${this.etherscanUrl}?${qs}`;
    if (this.etherscanApiKey) {
      url += `&apikey=${this.etherscanApiKey}`;
    }
    const resp = await fetchWithTimeout(url, {}, this.timeout);
    return resp.json();
  }

  private async etherscanPost(
    query: Record<string, string>,
    form: Record<string, string>,
  ): Promise<any> {
    const qs = Object.entries({chainid: '1', ...query, apikey: this.etherscanApiKey})
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    const body = Object.entries(form)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    const resp = await fetchWithTimeout(
      `${this.etherscanUrl}?${qs}`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body,
      },
      this.timeout,
    );
    return resp.json();
  }

  // --- CoinAPI implementation ---

  async getBalance(address: string): Promise<string> {
    const contract = ERC20_CONTRACTS[this.coin];

    if (contract) {
      // ERC-20 balanceOf call
      const paddedAddr = '0x' + address.slice(2).padStart(64, '0');
      const data = BALANCE_OF_SELECTOR + paddedAddr.slice(2);
      const result = await this.rpcCall('eth_call', [
        {to: contract, data},
        'latest',
      ]);
      return BigInt(result || '0x0').toString();
    }

    // Native ETH balance
    const result = await this.rpcCall('eth_getBalance', [address, 'latest']);
    return BigInt(result || '0x0').toString();
  }

  async getNonce(address: string): Promise<number> {
    // 'pending' counts TXs still in the mempool: a send made before the last one confirms
    // gets the next nonce instead of replacing it.
    const result = await this.rpcCall('eth_getTransactionCount', [
      address,
      'pending',
    ]);
    return Number(BigInt(result || '0x0'));
  }

  async getGasPrice(): Promise<GasEstimate> {
    const gasPrice = await this.rpcCall('eth_gasPrice', []);
    const gas = BigInt(gasPrice || '0x0');
    return {
      maxFeePerGas: gas * 2n,
      maxPriorityFeePerGas: gas / 10n,
    };
  }

  /**
   * Sends a signed TX. If that fails (a timeout, or "already known" / "nonce too low" when
   * it is sent again), the node is asked for the TX by its hash: if it has it, it was sent.
   */
  async broadcastTransaction(rawHex: string): Promise<string> {
    const txHex = rawHex.startsWith('0x') ? rawHex : '0x' + rawHex;
    const hash = '0x' + bytesToHex(keccak256(hexToBytes(txHex.slice(2))));
    try {
      return await this.rpcCall('eth_sendRawTransaction', [txHex]);
    } catch (e) {
      try {
        if (await this.rpcDirect('eth_getTransactionByHash', [hash])) return hash;
      } catch {
        // no answer either: report the send's own error
      }
      throw e;
    }
  }

  async getTransactionHistory(
    address: string,
    page: number = 1,
  ): Promise<Transaction[]> {
    // RPC nodes can't list history; Etherscan v2 has no keyless tier.
    if (!this.etherscanApiKey) {
      throw new Error(getT()('settings.etherscanKeyMissing'));
    }
    const contract = ERC20_CONTRACTS[this.coin];

    const params: Record<string, string> = {
      module: contract ? 'account' : 'account',
      action: contract ? 'tokentx' : 'txlist',
      address,
      sort: 'desc',
      page: String(page),
      offset: '20',
    };
    if (contract) {
      params.contractaddress = contract;
    }

    const json = await this.etherscanCall(params);
    if (json.status !== '1' || !json.result) {
      // status '0' with a string result is an error (e.g. "Missing/Invalid API
      // Key"); the genuine empty case is "No transactions found". Surface real
      // errors so a misconfigured key isn't mistaken for an empty history.
      const msg = typeof json.result === 'string' ? json.result : json.message;
      if (msg && !/no transactions found/i.test(msg)) {
        throw new Error(`Etherscan: ${msg}`);
      }
      return [];
    }

    return json.result.map((tx: any) => ({
      txid: tx.hash,
      coin: this.coin,
      from: tx.from,
      to: tx.to,
      amount: tx.value,
      fee: String(BigInt(tx.gasUsed || 0) * BigInt(tx.gasPrice || 0)),
      timestamp: Number(tx.timeStamp),
      confirmations: Number(tx.confirmations || 0),
      direction:
        tx.to?.toLowerCase() === address.toLowerCase()
          ? ('in' as const)
          : ('out' as const),
    }));
  }

  async estimateFee(): Promise<{low: number; medium: number; high: number}> {
    const gas = await this.getGasPrice();
    const medium = Number(gas.maxFeePerGas / BigInt(1e9)); // Gwei
    return {
      low: Math.max(1, Math.floor(medium * 0.5)),
      medium,
      high: Math.ceil(medium * 1.5),
    };
  }
}
