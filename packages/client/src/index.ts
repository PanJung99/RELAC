export function createApi(baseURL = '') {
  const base = baseURL.replace(/\/$/, '');
  return async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timeout = setTimeout(abort, 15000);
    try {
      const response = await fetch(`${base}/api${path}`, {
        method,
        signal: controller.signal,
        ...(body === undefined ? {} : {
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        const message = Array.isArray(result.message)
          ? result.message.map((issue: string | { message?: string }) =>
              typeof issue === 'string' ? issue : issue.message).join('；')
          : result.message;
        throw new Error(message || `请求失败（${response.status}）`);
      }
      return result as T;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  };
}
