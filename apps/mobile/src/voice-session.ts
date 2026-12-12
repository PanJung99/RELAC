import { createApi, HoldToTalk } from '@relac/client';
import type { Message, ServerEvent } from '@relac/contracts';

export type VoicePhase = 'connecting' | 'ready' | 'preparing' | 'recording' | 'uploading' |
  'transcribing' | 'thinking' | 'synthesizing' | 'playing' | 'disconnected';

export interface AudioDriver {
  prepare(): Promise<void>;
  record(): void;
  finish(): Promise<Uint8Array>;
  play(audio: Uint8Array, callbacks: { started(): void; completed(): void; failed(message: string): void }): Promise<void>;
  stop(): void;
  dispose(): void;
}

interface Events {
  phase(phase: VoicePhase): void;
  error(message: string): void;
  history(messages: Message[]): void;
  message(message: Message): void;
  discard(id: number): void;
  patch(id: number, patch: Partial<Message> | ((message: Message) => Partial<Message>)): void;
}

export class VoiceSession {
  private socket: WebSocket;
  private api: ReturnType<typeof createApi>;
  private audio: AudioDriver;
  private events: Events;
  private disposed = false;
  private abort = new AbortController();
  private phase: VoicePhase = 'connecting';
  private timer?: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private audioId?: number;
  private parts: Uint8Array[] = [];
  private audioSize = 0;
  private expectedSize = 0;
  private completePlayback?: () => void;
  private hold = new HoldToTalk();
  conversationId?: number;

  constructor(baseURL: string, characterId: number, audio: AudioDriver, events: Events,
    socketFactory: (url: string) => WebSocket = url => new WebSocket(url)) {
    this.audio = audio;
    this.events = events;
    this.api = createApi(baseURL);
    this.socket = socketFactory(`${baseURL.replace(/^http/, 'ws')}/api/chat`);
    this.socket.binaryType = 'arraybuffer';
    this.timer = setTimeout(() => this.fail('连接超时，请重新连接'), 15000);
    this.socket.onmessage = ({ data }) => {
      this.queue = this.queue.then(async () => {
        if (this.disposed) return;
        if (typeof data === 'string') await this.receive(JSON.parse(data) as ServerEvent, characterId);
        else if (this.hold.interrupting) return;
        else if (data instanceof ArrayBuffer) this.receiveAudio(new Uint8Array(data));
        else throw new Error('收到不支持的音频数据');
      }).catch(error => {
        if (!this.disposed) this.fail(error instanceof Error ? error.message : '处理语音失败');
      });
    };
    this.socket.onclose = () => {
      if (this.disposed) return;
      this.fail('连接已断开，请重新连接；电脑地址变化时可重新搜索。');
    };
    this.socket.onerror = () => this.fail('无法连接后端，请检查电脑服务和局域网连接');
    this.setPhase('connecting');
  }

  private setPhase(phase: VoicePhase) {
    if (phase === 'ready' || phase === 'disconnected') this.hold.reset();
    this.phase = phase;
    if (!this.disposed) this.events.phase(phase);
  }

  private send(event: object) {
    if (this.disposed || this.socket.readyState !== 1) return;
    this.socket.send(JSON.stringify(event));
  }

  private fail(message: string) {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.audio.stop();
    this.parts = [];
    this.setPhase('disconnected');
    this.events.error(message);
    this.dispose();
  }

  private receiveAudio(part: Uint8Array) {
    if (this.audioId === undefined) throw new Error('音频缺少对应消息');
    this.audioSize += part.length;
    if (this.audioSize > this.expectedSize || this.audioSize > 20 * 1024 * 1024)
      throw new Error('返回的音频过大或长度异常');
    this.parts.push(part);
  }

  private async receive(event: ServerEvent, characterId: number) {
    if (event.type === 'assessment') {
      this.events.patch(event.messageId, { assessment: event.assessment });
      return;
    }
    if (event.type === 'turn.interrupted') {
      this.hold.interrupting = false;
      if (event.messageId) {
        if (event.discarded) this.events.discard(event.messageId);
        else this.events.patch(event.messageId, { playbackStatus: 'completed' });
      }
      return;
    }
    if (this.hold.interrupting && event.type !== 'assistant.completed') return;
    switch (event.type) {
      case 'connected':
        this.send({ type: 'session.start', characterId });
        break;
      case 'session.ready': {
        this.conversationId = event.conversation.id;
        const history = await this.api<Message[]>(`/conversations/${this.conversationId}/messages`, 'GET', undefined, this.abort.signal);
        if (this.disposed) return;
        clearTimeout(this.timer);
        this.events.history(history);
        this.setPhase('ready');
        break;
      }
      case 'audio.ready':
        if (this.phase !== 'preparing') return;
        clearTimeout(this.timer);
        if (!this.hold.recording()) return this.cancelRecording();
        this.audio.record();
        this.setPhase('recording');
        this.timer = setTimeout(() => void this.finishRecording(), 80000);
        break;
      case 'transcript':
        this.events.message(event.message);
        this.setPhase('thinking');
        break;
      case 'assistant.start':
        this.events.message(event.message);
        break;
      case 'assistant.delta':
        this.events.patch(event.messageId, message => ({ content: message.content + event.text }));
        break;
      case 'assistant.completed':
        this.events.patch(event.messageId, { content: event.content, generationStatus: 'completed' });
        break;
      case 'state':
        this.setPhase(event.state === 'transcribing' ? 'transcribing' : 'synthesizing');
        break;
      case 'audio.output.start':
        if (!Number.isInteger(event.byteLength) || event.byteLength <= 0 || event.byteLength > 20 * 1024 * 1024 ||
            event.mimeType !== 'audio/mpeg') throw new Error('返回的语音格式或长度不支持');
        this.audioId = event.messageId;
        this.expectedSize = event.byteLength;
        this.audioSize = 0;
        this.parts = [];
        break;
      case 'audio.output.end': {
        if (event.messageId !== this.audioId || this.audioSize !== this.expectedSize)
          throw new Error('语音接收不完整，请重新连接');
        const audio = new Uint8Array(this.audioSize);
        let offset = 0;
        for (const part of this.parts) { audio.set(part, offset); offset += part.length; }
        this.parts = [];
        const messageId = event.messageId;
        const ended = () => this.disposed || this.completePlayback !== completed;
        const completed = () => {
          if (ended()) return;
          this.completePlayback = undefined;
          this.send({ type: 'playback.completed', messageId });
          this.events.patch(messageId, { playbackStatus: 'completed' });
        };
        this.completePlayback = completed;
        try {
          await this.audio.play(audio, {
            started: () => {
              if (ended()) return;
              this.send({ type: 'playback.started', messageId });
              this.events.patch(messageId, { playbackStatus: 'playing' });
              this.setPhase('playing');
            },
            completed,
            failed: message => {
              if (ended()) return;
              this.completePlayback = undefined;
              this.send({ type: 'playback.failed', messageId });
              this.events.patch(messageId, { playbackStatus: 'failed' });
              this.events.error(message);
            },
          });
        } catch (error) {
          if (!ended()) {
            this.completePlayback = undefined;
            this.send({ type: 'playback.failed', messageId });
            this.events.patch(messageId, { playbackStatus: 'failed' });
            this.events.error(error instanceof Error ? error.message : '语音播放失败');
          }
        }
        break;
      }
      case 'turn.completed':
        this.audioId = undefined;
        this.setPhase('ready');
        break;
      case 'error': {
        clearTimeout(this.timer);
        this.completePlayback = undefined;
        this.audio.stop();
        this.parts = [];
        this.audioId = undefined;
        this.events.error(event.message);
        if (this.conversationId) {
          const rows = await this.api<Message[]>(`/conversations/${this.conversationId}/messages`, 'GET', undefined, this.abort.signal);
          if (!this.disposed) this.events.history(rows);
          this.setPhase('ready');
        } else this.fail(event.message);
        break;
      }
    }
  }

  stopPlayback() {
    if (this.disposed || this.phase !== 'playing' || !this.completePlayback) return;
    this.completePlayback();
    this.audio.stop();
  }

  releaseHold(cancel = false) {
    const action = this.hold.release(cancel);
    if (this.phase !== 'recording') return;
    if (action === 'cancel') this.cancelRecording();
    if (action === 'send') void this.finishRecording();
  }

  private cancelRecording() {
    clearTimeout(this.timer);
    this.audio.stop();
    this.send({ type: 'audio.cancel' });
    this.setPhase('ready');
  }

  async startRecording(hold = false) {
    if (this.disposed || (hold ? !this.hold.begin(this.phase) : this.phase !== 'ready')) return;
    if (this.hold.interrupting) {
      this.completePlayback = undefined;
      this.audio.stop();
      this.audioId = undefined;
      this.parts = [];
      this.send({ type: 'turn.interrupt' });
    }
    this.events.error('');
    this.setPhase('preparing');
    try {
      await this.audio.prepare();
      if (this.disposed || this.socket.readyState !== 1) return;
      this.send({ type: 'audio.start', mimeType: 'audio/mp4' });
      this.timer = setTimeout(() => this.fail('录音连接超时，请重新连接'), 10000);
    } catch (error) {
      if (this.disposed) return;
      this.events.error(error instanceof Error ? error.message : '无法打开麦克风');
      this.setPhase('ready');
    }
  }

  async finishRecording() {
    if (this.disposed || this.phase !== 'recording') return;
    clearTimeout(this.timer);
    this.setPhase('uploading');
    try {
      const audio = await this.audio.finish();
      if (this.disposed || this.socket.readyState !== 1) return;
      if (!audio.length || audio.length > 10 * 1024 * 1024) throw new Error('录音为空或超过 10MiB，请重新连接后重试');
      const deadline = Date.now() + 15000;
      for (let offset = 0; offset < audio.length; offset += 64 * 1024) {
        while (this.socket.bufferedAmount > 512 * 1024) {
          if (this.disposed || this.socket.readyState !== 1) return;
          if (Date.now() > deadline) throw new Error('录音发送超时，请重新连接');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        if (this.disposed || this.socket.readyState !== 1) return;
        this.socket.send(audio.slice(offset, offset + 64 * 1024).buffer);
      }
      this.send({ type: 'audio.end' });
      this.setPhase('transcribing');
    } catch (error) {
      if (!this.disposed) this.fail(error instanceof Error ? error.message : '提交录音失败');
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.completePlayback = undefined;
    clearTimeout(this.timer);
    this.abort.abort();
    this.audio.dispose();
    this.parts = [];
    this.socket.onmessage = this.socket.onclose = this.socket.onerror = null;
    this.socket.close();
  }
}
