export const canHoldToTalk = (phase: string) =>
  ['ready', 'thinking', 'synthesizing', 'playing', 'playblocked'].includes(phase);

export class HoldToTalk {
  private pressed = false;
  private startedAt?: number;
  private releasedEarly = false;
  interrupting = false;

  begin(phase: string) {
    if (this.pressed || !canHoldToTalk(phase)) return false;
    this.pressed = true;
    this.startedAt = undefined;
    this.releasedEarly = false;
    this.interrupting = phase !== 'ready';
    return true;
  }

  recording() {
    if (this.pressed) this.startedAt = Date.now();
    return !this.releasedEarly;
  }

  release(cancel: boolean) {
    if (!this.pressed) return;
    this.pressed = false;
    if (this.startedAt === undefined) {
      this.releasedEarly = true;
      return;
    }
    return cancel || Date.now() - this.startedAt < 300 ? 'cancel' : 'send';
  }

  reset() {
    this.pressed = this.releasedEarly = this.interrupting = false;
    this.startedAt = undefined;
  }
}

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
