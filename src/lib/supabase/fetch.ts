/**
 * fetch for server-side Supabase clients, bounded so an unreachable database
 * cannot hang a page.
 *
 * postgrest-js retries a failed read three times (1s + 2s + 4s), so a dead
 * host cost 7s per query and pages with sequential queries took ~15s. Here a
 * read gets one quick retry for a transient DNS/socket blip, then a synthetic
 * 504, which postgrest-js reports as an ordinary `{ error }` and does not
 * retry. Writes are never retried; they still reject as before.
 */
const READ_TIMEOUT_MS = 8_000;
const WRITE_TIMEOUT_MS = 20_000;
const RETRY_DELAY_MS = 200;

export async function boundedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  // File uploads and downloads legitimately take longer.
  if (url.includes('/storage/v1/')) return fetch(input, init);

  const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD';
  const attempt = () => {
    const timeout = AbortSignal.timeout(isRead ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return fetch(input, { ...init, signal });
  };
  if (!isRead) return attempt();

  let failure: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (init.signal?.aborted) throw err;
      failure = err;
      // A timeout already used the whole budget; only retry fast failures.
      if (err instanceof Error && err.name === 'TimeoutError') break;
      if (i === 0) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
  console.error('[supabase] unreachable:', failure instanceof Error ? failure.message : failure);
  return new Response(
    JSON.stringify({ code: 'DB_UNREACHABLE', message: 'fetch failed: database unreachable', details: null, hint: null }),
    { status: 504, headers: { 'content-type': 'application/json' } },
  );
}
