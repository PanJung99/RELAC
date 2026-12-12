export const difficultyLabels = {
  A1: '入门', A2: '基础', B1: '中级', B2: '中高级', C1: '高级', C2: '精通',
} as const;

export const issueStyles = {
  grammar: { title: '语法纠错', color: '#a64e43' },
  vocabulary: { title: '用词建议', color: '#85651c' },
  naturalness: { title: '表达优化', color: '#a15c21' },
  clarity: { title: '表达清晰度', color: '#37678c' },
};

export function coachSummary<T extends { assessment?: { status: string; issues: unknown[] } }>(messages: T[]) {
  const assessed = messages.filter(row => row.assessment).reverse();
  const suggestions = assessed.filter(row => row.assessment!.issues.length);
  const count = suggestions.reduce((n, row) => n + row.assessment!.issues.length, 0);
  const pending = assessed.some(row => row.assessment!.status === 'pending');
  const latest = assessed[0]?.assessment;
  const status = !latest ? '说一句英语，建议会出现在这里。'
    : latest.status === 'error' ? '最近一句评估失败，不影响继续聊天。'
    : latest.status === 'pending' ? '正在评估最近一句…'
    : !latest.issues.length ? '最近一句没有需要改进的地方。'
    : pending ? '还有发言正在评估…' : '';
  return { suggestions, count, pending, status };
}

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
