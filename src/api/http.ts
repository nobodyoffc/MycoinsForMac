/** Thrown by fetchWithTimeout when the server doesn't answer in time. */
export class RequestTimeoutError extends Error {
  constructor(public readonly timeoutMs: number, url: string) {
    // Only scheme, host and path: the query string can hold an API key.
    super(`Request timed out after ${timeoutMs}ms: ${url.split('?')[0]}`);
    this.name = 'RequestTimeoutError';
  }
}

/**
 * fetch() with a hard timeout.
 *
 * The webview's fetch has no built-in timeout, so a slow or unreachable server
 * (e.g. a public explorer that's down, or the network not yet up after the Mac
 * wakes) would hang forever. That stalls Promise.all in fetchAllBalances and
 * leaves the dashboard's refresh spinner stuck (isLoading never clears).
 */
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = 15000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {...options, signal: controller.signal});
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new RequestTimeoutError(timeoutMs, url);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
