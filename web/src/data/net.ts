// Fetch with a hard timeout. Pure (no DOM globals beyond fetch/AbortController) so it is unit-testable.
export const FETCH_TIMEOUT_MS = 15000;

export class FetchTimeoutError extends Error { constructor(url: string, ms: number) { super(`${url} timed out after ${ms} ms`); this.name = "FetchTimeoutError"; } }

/** fetch + body read bounded by one timer; the timer aborts the request AND the body stream. */
export async function fetchWithTimeout<T>(url: string, read: (r: Response) => Promise<T>, init: RequestInit = {}, timeoutMs = FETCH_TIMEOUT_MS): Promise<{ res: Response; value: T }> {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    const value = await read(res);
    return { res, value };
  } catch (e) {
    if (timedOut) throw new FetchTimeoutError(url, timeoutMs);
    throw e;
  } finally { clearTimeout(timer); }
}
