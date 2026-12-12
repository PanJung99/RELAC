import { api, type Message } from "./api";
import { HoldToTalk } from "@relac/client";

export type VoicePhase =
  | "connecting"
  | "ready"
  | "preparing"
  | "recording"
  | "transcribing"
  | "thinking"
  | "synthesizing"
  | "playing"
  | "playblocked"
  | "disconnected";
interface Events {
  phase(value: VoicePhase): void;
  error(message: string): void;
  history(messages: Message[]): void;
  message(message: Message): void;
  discard(id: number): void;
  patch(
    id: number,
    patch: Partial<Message> | ((message: Message) => Partial<Message>),
  ): void;
}

export class VoiceSession {
  private socket: WebSocket;
  private disposed = false;
  private phase: VoicePhase = "connecting";
  private abort = new AbortController();
  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private recordingTimer?: ReturnType<typeof setTimeout>;
  private inputBytes = 0;
  private hold = new HoldToTalk();
  private historyUpdates?: Map<number, Message["assessment"]>;
  private player?: HTMLAudioElement;
  private audioURL?: string;
  private audioId?: number;
  private audioType = "";
  private audioParts: ArrayBuffer[] = [];
  private audioSize = 0;
  private expectedSize = 0;
  conversationId?: number;

  constructor(
    characterId: number,
    private events: Events,
  ) {
    const url = new URL("/api/chat", window.location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.socket = new WebSocket(url);
    this.socket.binaryType = "arraybuffer";
    this.socket.onmessage = ({ data }) => {
      if (this.disposed) return;
      if (data instanceof ArrayBuffer) {
        if (!this.audioId) return;
        this.audioSize += data.byteLength;
        if (this.audioSize > 20 * 1024 * 1024) {
          this.failPlayback("返回的音频过大");
          return;
        }
        this.audioParts.push(data);
      } else {
        void this.receive(JSON.parse(data), characterId).catch(
          (error: unknown) => {
            if (!this.disposed) {
              this.events.error(
                error instanceof Error ? error.message : "处理回复失败",
              );
              if (this.phase === "connecting") this.socket.close();
            }
          },
        );
      }
    };
    this.socket.onclose = () => {
      if (this.disposed) return;
      this.stopMedia();
      this.clearPlayer();
      this.setPhase("disconnected");
      this.events.error("连接已断开，请重新连接");
    };
    this.socket.onerror = () =>
      this.events.error("无法连接后端，请确认服务已启动");
  }

  private setPhase(phase: VoicePhase) {
    if (phase === "ready" || phase === "disconnected") this.hold.reset();
    this.phase = phase;
    if (!this.disposed) this.events.phase(phase);
  }

  private send(event: object) {
    if (this.socket.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify(event));
  }

  private async loadHistory() {
    // An assessment may finish between the database read and the HTTP response.
    const updates = new Map<number, Message["assessment"]>();
    this.historyUpdates = updates;
    try {
      const history = await api<Message[]>(
        `/conversations/${this.conversationId}/messages`, "GET", undefined, this.abort.signal,
      );
      if (this.disposed || this.historyUpdates !== updates) return;
      for (const row of history) {
        if (updates.has(row.id)) row.assessment = updates.get(row.id);
      }
      this.events.history(history);
    } finally {
      if (this.historyUpdates === updates) this.historyUpdates = undefined;
    }
  }

  private async receive(event: Record<string, any>, characterId: number) {
    if (event.type === "assessment") {
      this.historyUpdates?.set(event.messageId, event.assessment);
      this.events.patch(event.messageId, { assessment: event.assessment });
      return;
    }
    if (event.type === "turn.interrupted") {
      this.hold.interrupting = false;
      if (event.messageId) {
        if (event.discarded) this.events.discard(event.messageId);
        else this.events.patch(event.messageId, { playbackStatus: "completed" });
      }
      return;
    }
    if (this.hold.interrupting && event.type !== "assistant.completed") return;
    switch (event.type) {
      case "connected":
        this.send({ type: "session.start", characterId });
        break;
      case "session.ready": {
        this.conversationId = event.conversation.id;
        await this.loadHistory();
        if (this.disposed) return;
        this.setPhase("ready");
        break;
      }
      case "audio.ready":
        if (!this.hold.recording()) return this.cancelRecording();
        this.beginRecorder();
        break;
      case "transcript":
        this.events.message(event.message);
        this.setPhase("thinking");
        break;
      case "assistant.start":
        this.events.message(event.message);
        break;
      case "assistant.delta":
        this.events.patch(event.messageId, (message) => ({
          content: message.content + event.text,
        }));
        break;
      case "assistant.completed":
        this.events.patch(event.messageId, {
          content: event.content,
          generationStatus: "completed",
        });
        break;
      case "state":
        this.setPhase(
          event.state === "transcribing" ? "transcribing" : "synthesizing",
        );
        break;
      case "audio.output.start":
        this.audioId = event.messageId;
        this.audioType = event.mimeType;
        this.expectedSize = event.byteLength;
        this.audioSize = 0;
        this.audioParts = [];
        break;
      case "audio.output.end":
        if (
          this.audioSize !== this.expectedSize ||
          event.messageId !== this.audioId
        ) {
          this.failPlayback("语音接收不完整，请重试");
          break;
        }
        this.clearPlayer();
        this.audioURL = URL.createObjectURL(
          new Blob(this.audioParts, { type: this.audioType }),
        );
        this.audioParts = [];
        this.player = new Audio(this.audioURL);
        this.player.onplaying = () => {
          this.send({ type: "playback.started", messageId: this.audioId });
          this.setPhase("playing");
          this.events.patch(this.audioId!, { playbackStatus: "playing" });
        };
        this.player.onended = () => this.stopPlayback();
        this.player.onerror = () =>
          this.failPlayback("语音播放失败，请检查 TTS 的音频格式");
        await this.play();
        break;
      case "turn.completed":
        this.audioId = undefined;
        this.setPhase("ready");
        break;
      case "error":
        this.stopMedia();
        this.clearPlayer();
        this.audioParts = [];
        this.events.error(event.message);
        // Reload persisted statuses after an ASR, model, or playback failure.
        if (this.conversationId) await this.loadHistory();
        if (!this.disposed)
          this.setPhase(this.conversationId ? "ready" : "disconnected");
        break;
    }
  }

  releaseHold(cancel = false) {
    const action = this.hold.release(cancel);
    if (this.phase !== "recording") return;
    if (action === "cancel") this.cancelRecording();
    if (action === "send") this.finishRecording();
  }

  private cancelRecording() {
    this.stopMedia();
    this.send({ type: "audio.cancel" });
    this.setPhase("ready");
  }

  async startRecording(hold = false) {
    if (this.disposed || (hold ? !this.hold.begin(this.phase) : this.phase !== "ready")) return;
    if (this.hold.interrupting) {
      this.clearPlayer();
      this.audioId = undefined;
      this.audioParts = [];
      this.send({ type: "turn.interrupt" });
    }
    this.setPhase("preparing");
    this.events.error("");
    try {
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      ) {
        throw new Error(
          "录音需要支持麦克风的浏览器，请通过 localhost 或 HTTPS 打开",
        );
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (this.disposed || this.socket.readyState !== WebSocket.OPEN) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      const mimeType = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("当前浏览器没有可用的录音格式");
      this.recorder = new MediaRecorder(stream, { mimeType });
      this.send({ type: "audio.start", mimeType: this.recorder.mimeType });
    } catch (error) {
      this.stopMedia();
      this.events.error(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "请允许麦克风权限后再试一次"
          : error instanceof Error
            ? error.message
            : "无法打开麦克风",
      );
      if (!this.disposed) this.setPhase("ready");
    }
  }

  private beginRecorder() {
    if (!this.recorder || !this.stream || this.disposed) return;
    this.inputBytes = 0;
    this.recorder.ondataavailable = ({ data }) => {
      if (
        !data.size ||
        this.disposed ||
        this.socket.readyState !== WebSocket.OPEN
      )
        return;
      this.inputBytes += data.size;
      if (
        this.inputBytes > 10 * 1024 * 1024 ||
        this.socket.bufferedAmount > 2 * 1024 * 1024
      ) {
        this.events.error("录音过大或网络发送过慢，请重新连接后缩短录音");
        this.socket.close();
        return;
      }
      for (let offset = 0; offset < data.size; offset += 64 * 1024)
        this.socket.send(data.slice(offset, offset + 64 * 1024));
    };
    this.recorder.onstop = () => {
      this.stream?.getTracks().forEach((track) => track.stop());
      this.stream = undefined;
      if (this.disposed || this.socket.readyState !== WebSocket.OPEN) return;
      this.send({ type: "audio.end" });
      this.setPhase("transcribing");
    };
    this.recorder.onerror = () => {
      this.events.error("录音发生错误，请重新连接");
      this.socket.close();
    };
    this.recorder.start(250);
    this.setPhase("recording");
    this.recordingTimer = setTimeout(() => this.finishRecording(), 80000);
  }

  finishRecording() {
    clearTimeout(this.recordingTimer);
    if (this.recorder?.state === "recording") this.recorder.stop();
  }

  stopPlayback() {
    if (this.disposed || this.phase !== "playing" || !this.player || this.audioId === undefined) return;
    const messageId = this.audioId;
    this.clearPlayer();
    this.send({ type: "playback.completed", messageId });
    this.events.patch(messageId, { playbackStatus: "completed" });
  }

  async play() {
    const player = this.player;
    try {
      await player?.play();
    } catch (error) {
      if (this.disposed || player !== this.player) return;
      if (error instanceof DOMException && error.name === "NotAllowedError")
        this.setPhase("playblocked");
      else this.failPlayback("语音播放失败");
    }
  }

  private failPlayback(message: string) {
    if (this.audioId) {
      this.send({ type: "playback.failed", messageId: this.audioId });
      this.events.patch(this.audioId, { playbackStatus: "failed" });
    }
    this.clearPlayer();
    this.audioParts = [];
    this.events.error(message);
  }

  private clearPlayer() {
    if (this.player) {
      this.player.onended = this.player.onerror = this.player.onplaying = null;
      this.player.pause();
      this.player.removeAttribute("src");
      this.player.load();
      this.player = undefined;
    }
    if (this.audioURL) URL.revokeObjectURL(this.audioURL);
    this.audioURL = undefined;
  }

  private stopMedia() {
    clearTimeout(this.recordingTimer);
    if (this.recorder) {
      this.recorder.onstop =
        this.recorder.ondataavailable =
        this.recorder.onerror =
          null;
      if (this.recorder.state !== "inactive") this.recorder.stop();
      this.recorder = undefined;
    }
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
  }

  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.stopMedia();
    this.clearPlayer();
    this.socket.onmessage = this.socket.onclose = this.socket.onerror = null;
    this.socket.close();
  }
}
