export class ChatLifecycle {
  private state: string | null;
  private requestingPermission = false;
  private disposed = false;
  private resumed?: () => void;
  private suspend: () => void;

  constructor(state: string | null, suspend: () => void) {
    this.state = state;
    this.suspend = suspend;
  }

  change(state: string) {
    this.state = state;
    if (this.disposed) return;
    if (state === 'active') this.resumed?.();
    else if (state === 'background' && !this.requestingPermission) {
      this.dispose();
      this.suspend();
    }
  }

  async ensurePermission<T extends { granted: boolean }>(
    get: () => Promise<T>, request: () => Promise<T>,
  ): Promise<T> {
    const permission = await get();
    if (permission.granted || this.disposed) return permission;
    return this.requestPermission(request);
  }

  async requestPermission<T>(request: () => Promise<T>): Promise<T> {
    this.requestingPermission = true;
    try {
      return await request();
    } finally {
      // Android 权限窗口会暂停 Activity；收到结果后也要等页面恢复才能打开麦克风。
      if (!this.disposed && this.state !== 'active') {
        await new Promise<void>(resolve => { this.resumed = resolve; });
      }
      this.resumed = undefined;
      this.requestingPermission = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.resumed?.();
  }
}
