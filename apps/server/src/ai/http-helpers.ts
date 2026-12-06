import { AiAbortedError, AiProviderError } from './types.js';

/** Map an upstream HTTP status code to a safe provider-neutral AiProviderError. */
export function mapHttpStatus(status: number, retryAfterHeader: string | null): AiProviderError {
  if (status === 401) return new AiProviderError('auth');
  if (status === 403) return new AiProviderError('permission');
  if (status === 404) return new AiProviderError('model_unavailable');
  if (status === 429) {
    const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : NaN;
    return new AiProviderError(
      'rate_limited',
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }
  if (status === 400 || status === 422) return new AiProviderError('bad_request');
  if (status >= 500) return new AiProviderError('overloaded');
  return new AiProviderError('unknown');
}

/**
 * Execute `fetch` with a combined caller AbortSignal and per-request timeout,
 * throwing AiAbortedError on caller cancel and AiProviderError('timeout'|'network') on failure.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  callerSignal: AbortSignal,
): Promise<Response> {
  if (callerSignal.aborted) throw new AiAbortedError();

  const ac = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => ac.abort();
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } catch (err) {
    if (callerSignal.aborted) throw new AiAbortedError();
    if (timedOut) throw new AiProviderError('timeout');
    void err;
    throw new AiProviderError('network');
  } finally {
    clearTimeout(timer);
    callerSignal.removeEventListener('abort', onCallerAbort);
  }
}

/** Parse Server-Sent Events from a Fetch ReadableStream, yielding each `data:` payload string. */
export async function* readSseData(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      if (signal.aborted) throw new AiAbortedError();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replaceAll('\r\n', '\n');
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLines: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length > 0) yield dataLines.join('\n');
      }
    }
    if (buffer.trim()) {
      const dataLines: string[] = [];
      for (const line of buffer.split('\n')) {
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length > 0) yield dataLines.join('\n');
    }
  } catch (err) {
    if (signal.aborted) throw new AiAbortedError();
    if (err instanceof AiAbortedError || err instanceof AiProviderError) throw err;
    throw new AiProviderError('network');
  } finally {
    reader.releaseLock();
  }
}
