import {
  AudioModule, createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync,
  setAudioModeAsync, type AudioPlayer, type AudioRecorder,
} from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import type { AudioDriver } from './voice-session';

const recordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  numberOfChannels: 1,
  sampleRate: 24000,
  bitRate: 64000,
};

export class NativeAudio implements AudioDriver {
  private recorder?: AudioRecorder;
  private player?: AudioPlayer;
  private recordingFile?: File;
  private playbackFile?: File;
  private listener?: { remove(): void };
  private recordingListener?: { remove(): void };
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private onError: (message: string) => void;

  constructor(onError: (message: string) => void,
    private readonly requestPermission: () => Promise<{ granted: boolean }> = requestRecordingPermissionsAsync) {
    this.onError = onError;
  }

  async prepare() {
    const permission = await this.requestPermission();
    if (this.disposed) return;
    if (!permission.granted) throw new Error('请在系统设置中允许 RELAC 使用麦克风');
    this.clearPlayback();
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, shouldPlayInBackground: false });
    if (this.disposed) return;
    const recorder = new AudioModule.AudioRecorder(recordingOptions);
    this.recorder = recorder;
    this.recordingListener = recorder.addListener('recordingStatusUpdate', status => {
      if (status.hasError && !this.disposed) this.onError(status.error || '录音被系统中断，请重新连接');
    });
    try {
      await recorder.prepareToRecordAsync(recordingOptions);
    } catch (error) {
      if (this.recorder === recorder) this.releaseRecorder();
      throw error;
    }
    if (this.disposed) { this.releaseRecorder(); return; }
    if (recorder.uri) this.recordingFile = new File(recorder.uri);
  }

  record() {
    if (!this.recorder || this.disposed) throw new Error('麦克风未准备好');
    this.recorder.record();
  }

  async finish(): Promise<Uint8Array> {
    const recorder = this.recorder;
    if (!recorder) throw new Error('没有正在录制的音频');
    try {
      await recorder.stop();
      if (!recorder.uri) throw new Error('录音文件未生成');
      this.recordingFile = new File(recorder.uri);
      if (this.recordingFile.size > 10 * 1024 * 1024) throw new Error('录音超过 10MiB，请缩短录音');
      return await this.recordingFile.bytes();
    } finally {
      this.releaseRecorder();
      this.deleteRecording();
      if (!this.disposed) await setAudioModeAsync({ allowsRecording: false });
    }
  }

  async play(audio: Uint8Array, callbacks: { started(): void; completed(): void; failed(message: string): void }) {
    this.clearPlayback();
    const version = this.playbackVersion;
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, shouldPlayInBackground: false });
    if (this.disposed || version !== this.playbackVersion) return;
    const file = new File(Paths.cache, `relac-reply-${Date.now()}.mp3`);
    this.playbackFile = file;
    file.create({ overwrite: true });
    file.write(audio);
    const player = createAudioPlayer(file.uri, { updateInterval: 100 });
    this.player = player;
    let started = false;
    this.listener = player.addListener('playbackStatusUpdate', status => {
      if (this.disposed || this.player !== player) return;
      if (status.error) {
        this.clearPlayback();
        callbacks.failed('语音播放失败，请重新尝试');
        return;
      }
      if (status.playing && !started) {
        started = true;
        clearTimeout(this.timer);
        callbacks.started();
      }
      if (status.didJustFinish) {
        this.clearPlayback();
        callbacks.completed();
      }
    });
    this.timer = setTimeout(() => {
      if (this.player !== player) return;
      this.clearPlayback();
      callbacks.failed('语音加载超时');
    }, 10000);
    player.play();
  }

  private releaseRecorder() {
    this.recordingListener?.remove();
    this.recordingListener = undefined;
    this.recorder?.release();
    this.recorder = undefined;
  }

  private deleteRecording() {
    this.deleteFile(this.recordingFile);
    this.recordingFile = undefined;
  }

  private deleteFile(file?: File) {
    try { if (file?.exists) file.delete(); } catch { /* The OS also clears cache files. */ }
  }

  private playbackVersion = 0;
  private clearPlayback() {
    this.playbackVersion++;
    clearTimeout(this.timer);
    this.listener?.remove();
    this.listener = undefined;
    this.player?.remove();
    this.player = undefined;
    this.deleteFile(this.playbackFile);
    this.playbackFile = undefined;
  }

  stop() {
    this.clearPlayback();
    const recorder = this.recorder;
    this.recordingListener?.remove();
    this.recordingListener = undefined;
    this.recorder = undefined;
    if (recorder) {
      void recorder.stop().catch(() => {}).finally(() => {
        if (recorder.uri) {
          const file = new File(recorder.uri);
          this.deleteFile(file);
        }
        recorder.release();
      });
    }
    this.deleteRecording();
  }

  dispose() {
    this.disposed = true;
    this.stop();
  }
}
