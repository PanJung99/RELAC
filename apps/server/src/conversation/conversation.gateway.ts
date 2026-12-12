import { randomUUID } from 'node:crypto';
import { speechText } from '@relac/markdown';
import { HttpException, Logger, OnModuleDestroy } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { RawData, WebSocket } from 'ws';
import { z } from 'zod';
import { basePersona, characterTitle, constraints, difficulty } from '../config/prompts/conversation.json';
import A1 from '../config/prompts/difficulty/a1.json';
import A2 from '../config/prompts/difficulty/a2.json';
import B1 from '../config/prompts/difficulty/b1.json';
import B2 from '../config/prompts/difficulty/b2.json';
import C1 from '../config/prompts/difficulty/c1.json';
import C2 from '../config/prompts/difficulty/c2.json';
import { parseBody, ServiceConfig, SettingsService } from '../settings/settings.service';
import { ConversationService } from './conversation.service';
import { AssessmentService } from './assessment.service';
import { SpeechProviderService } from './speech-provider.service';
import { summaryBatch, summarySystem, withSummary } from './rolling-summary';
import type { Turn } from './context-window';
import { serializeError } from './diagnostics';

const profiles = { A1, A2, B1, B2, C1, C2 };

export function buildSystemPrompt(characterPrompt: string, level: keyof typeof profiles | null) {
  const profile = level && profiles[level];
  const section = level && profile ? [
    [
      `# ${difficulty.title}`,
      difficulty.target.replace('{level}', level).replace('{name}', difficulty.names[level]),
      ...difficulty.instructions,
      ...Object.values(profile).flat(),
      ...difficulty.support,
      ...difficulty.persona,
      ...difficulty.check,
    ].join('\n'),
  ] : [];
  const rules = [...constraints.replyLength, ...constraints.outputFormat, ...constraints.conversationBehavior];
  return [
    `# ${basePersona.title}\n${basePersona.instructions.join('\n')}`,
    `# ${characterTitle}\n${characterPrompt}`,
    ...section,
    `# ${constraints.title}\n${rules.map(rule => `- ${rule}`).join('\n')}`,
  ].join('\n\n');
}

const controlSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session.start'), characterId: z.number().int().positive() }),
  z.object({ type: z.literal('audio.start'), mimeType: z.string().max(100) }),
  z.object({ type: z.literal('audio.end') }),
  z.object({ type: z.literal('audio.cancel') }),
  z.object({ type: z.literal('turn.interrupt') }),
  z.object({ type: z.literal('playback.started'), messageId: z.number().int().positive() }),
  z.object({ type: z.literal('playback.completed'), messageId: z.number().int().positive() }),
  z.object({ type: z.literal('playback.failed'), messageId: z.number().int().positive() }),
]);
type Phase = 'idle' | 'opening' | 'recording' | 'processing' | 'playback' | 'closed';
interface Session {
  phase: Phase;
  conversationId?: number;
  assistantId?: number;
  requestId?: string;
  locked: boolean;
  chunks: Buffer[];
  size: number;
  mimeType: string;
  abort: AbortController;
  interrupted?: { messageId: number; discarded: boolean };
  timer?: NodeJS.Timeout;
  queue: Promise<void>;
}

@WebSocketGateway({ path: '/api/chat', maxPayload: 1024 * 1024 })
export class ConversationGateway implements OnGatewayConnection, OnModuleDestroy {
  private readonly logger = new Logger(ConversationGateway.name);
  private readonly clients = new Map<WebSocket, Session>();
  private readonly cleanup = new Set<Promise<void>>();
  private readonly shutdown = new AbortController();
  constructor(private readonly conversations: ConversationService,
    private readonly coach: AssessmentService,
    private readonly settings: SettingsService, private readonly speech: SpeechProviderService) {}

  handleConnection(socket: WebSocket) {
    const session: Session = { phase: 'idle', locked: false, chunks: [], size: 0, mimeType: '', abort: new AbortController(), queue: Promise.resolve() };
    this.clients.set(socket, session);
    socket.on('message', (raw, binary) => {
      // runTurn occupies the queue. Signal cancellation now, then acknowledge it in order.
      if (!binary && session.phase === 'processing') {
        try {
          if (JSON.parse(raw.toString())?.type === 'turn.interrupt') session.abort.abort();
        } catch { /* receive reports malformed frames */ }
      }
      if (session.phase === 'processing' && binary) {
        this.send(socket, { type: 'error', message: 'Conversation is busy' });
        return;
      }
      session.queue = session.queue.then(() => this.receive(socket, session, raw, binary)).catch((error: unknown) => {
        if (!(error instanceof HttpException) && !(error instanceof SyntaxError)) this.logError(session, 'websocket', error);
        this.send(socket, { type: 'error', message: error instanceof HttpException
          ? error.message : error instanceof SyntaxError ? 'Invalid JSON' : 'Invalid request' });
      });
    });
    socket.on('close', () => {
      const phase = session.phase;
      session.phase = 'closed';
      session.abort.abort();
      clearTimeout(session.timer);
      this.clients.delete(socket);
      const cleanup = session.queue.then(async () => {
        if (phase === 'playback' && session.assistantId) {
          await this.conversations.updateMessage(session.assistantId, { playbackStatus: 'failed' });
        }
      }).finally(() => this.release(session));
      this.cleanup.add(cleanup);
      void cleanup.catch(error => this.logError(session, 'cleanup', error)).finally(() => this.cleanup.delete(cleanup));
    });
    socket.on('error', error => { this.logError(session, 'websocket', error); socket.close(); });
    this.send(socket, { type: 'connected' });
  }

  private send(socket: WebSocket, event: object) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  }

  private logError(session: Session, stage: string, error: unknown) {
    this.logger.error({ stage, requestId: session.requestId, conversationId: session.conversationId,
      messageId: session.assistantId, error: serializeError(error) });
  }

  private release(session: Session) {
    clearTimeout(session.timer);
    if (session.locked && session.conversationId) this.conversations.release(session.conversationId);
    session.locked = false;
    session.assistantId = undefined;
    session.requestId = undefined;
    session.chunks = [];
    session.size = 0;
    if (session.phase !== 'closed') session.phase = 'idle';
  }

  private async receive(socket: WebSocket, session: Session, raw: RawData, binary: boolean) {
    if (session.phase === 'closed') return;
    if (binary) {
      if (session.phase !== 'recording') throw new HttpException('Audio is not expected', 409);
      const chunk = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer);
      session.size += chunk.length;
      if (session.size > 10 * 1024 * 1024) {
        this.release(session);
        throw new HttpException('Audio exceeds 10 MiB', 413);
      }
      session.chunks.push(chunk);
      return;
    }
    const event = parseBody(controlSchema, JSON.parse(raw.toString()));
    if (event.type === 'session.start') {
      if (session.phase !== 'idle') throw new HttpException('Session is busy', 409);
      session.phase = 'opening';
      try {
        const conversation = await this.conversations.resume(event.characterId);
        if ((session.phase as Phase) === 'closed') return;
        session.conversationId = conversation.id;
        session.phase = 'idle';
        this.send(socket, { type: 'session.ready', conversation });
      } catch (error) { if ((session.phase as Phase) !== 'closed') session.phase = 'idle'; throw error; }
      return;
    }
    if (event.type === 'turn.interrupt') {
      if (session.phase === 'playback' && session.assistantId) {
        const messageId = session.assistantId;
        await this.conversations.updateMessage(messageId, { playbackStatus: 'completed' });
        session.interrupted = { messageId, discarded: false };
        this.release(session);
      }
      this.send(socket, { type: 'turn.interrupted', ...session.interrupted });
      session.interrupted = undefined;
      return;
    }
    if (event.type === 'audio.cancel') {
      if (session.phase === 'recording') this.release(session);
      return;
    }
    if (event.type === 'audio.start') {
      if (session.phase !== 'idle' || !session.conversationId) throw new HttpException('Start an idle session first', 409);
      if (!/^audio\/(webm|ogg|wav|x-wav|mp4|mpeg)(;.*)?$/.test(event.mimeType)) throw new HttpException('Unsupported audio type', 400);
      this.conversations.acquire(session.conversationId);
      session.locked = true;
      session.abort = new AbortController();
      session.requestId = randomUUID();
      session.phase = 'recording';
      session.mimeType = event.mimeType;
      session.timer = setTimeout(() => {
        this.logError(session, 'recording', new Error('Recording timed out'));
        this.send(socket, { type: 'error', message: 'Recording timed out' });
        this.release(session);
      }, 90000);
      this.send(socket, { type: 'audio.ready' });
      return;
    }
    if (event.type === 'audio.end') {
      if (session.phase !== 'recording') throw new HttpException('No recording in progress', 409);
      clearTimeout(session.timer);
      session.timer = undefined;
      if (!session.size) { this.release(session); throw new HttpException('Audio is empty', 400); }
      session.phase = 'processing';
      await this.runTurn(socket, session);
      return;
    }
    if (session.phase !== 'playback' || event.messageId !== session.assistantId) throw new HttpException('No matching playback', 409);
    const status = event.type === 'playback.started' ? 'playing'
      : event.type === 'playback.completed' ? 'completed' : 'failed';
    if (status === 'failed') this.logError(session, 'playback', new Error('Client reported playback failure'));
    await this.conversations.updateMessage(event.messageId, { playbackStatus: status });
    if (status !== 'playing') {
      this.release(session);
      this.send(socket, { type: 'turn.completed', messageId: event.messageId });
    }
  }

  private readonly summarizing = new Set<number>();

  private startSummary(llm: ServiceConfig, system: string,
    conversation: Awaited<ReturnType<ConversationService['conversation']>>,
    rows: Awaited<ReturnType<ConversationService['context']>>,
    audit: { conversationId: number; requestId: string }) {
    const { id, summary, summarizedThrough } = conversation;
    if (this.summarizing.has(id) || this.shutdown.signal.aborted) return;
    this.summarizing.add(id);
    const run = async () => {
      let previous = summary;
      let cursor = summarizedThrough;
      let pending = rows;
      while (!this.shutdown.signal.aborted) {
        const batch = summaryBatch(system, previous, pending, llm.contextWindow);
        if (!batch) return;
        let text = '';
        const input: Turn[] = [{ role: 'user', content: batch.content }];
        for await (const delta of this.speech.reply(llm, summarySystem(llm.contextWindow), input, this.shutdown.signal, audit, 'summary')) {
          text += delta;
        }
        text = text.trim();
        if (!text || this.shutdown.signal.aborted) return;
        if (!await this.conversations.saveSummary(id, cursor, batch.through, text)) return;
        previous = text;
        cursor = batch.through;
        pending = pending.filter(row => row.position > cursor);
      }
    };
    const task = run().catch(error => {
      if (!this.shutdown.signal.aborted) this.logger.error({ ...audit, stage: 'summary', error: serializeError(error) });
    }).finally(() => {
      this.summarizing.delete(id);
      this.cleanup.delete(task);
    });
    this.cleanup.add(task);
  }

  private startAssessment(llm: ServiceConfig, context: Turn[],
    audit: { conversationId: number; messageId: number; requestId: string }) {
    // An interruption only cancels the role's response. Assessment belongs to the user message.
    const task = this.coach.assess(llm, context, audit, this.shutdown.signal)
      .catch(error => {
        this.logger.error({ ...audit, stage: 'assessment', error: serializeError(error) });
        return { status: 'error', issues: [] };
      })
      .then(result => {
        for (const [client, current] of this.clients) {
          if (current.conversationId === audit.conversationId)
            this.send(client, { type: 'assessment', messageId: audit.messageId, assessment: result });
        }
      });
    this.cleanup.add(task);
    void task.catch(error => this.logger.error(serializeError(error))).finally(() => this.cleanup.delete(task));
  }

  private async runTurn(socket: WebSocket, session: Session) {
    let content = '';
    let generated = false;
    let stage = 'settings';
    try {
      const [asr, llm, tts] = await Promise.all([
        this.settings.require('asr'), this.settings.require('llm'), this.settings.require('tts'),
      ]);
      this.send(socket, { type: 'state', state: 'transcribing' });
      stage = 'asr';
      const transcription = await this.speech.transcribe(asr, Buffer.concat(session.chunks), session.mimeType,
        session.abort.signal, { requestId: session.requestId!, conversationId: session.conversationId! });
      session.chunks = [];
      session.abort.signal.throwIfAborted();
      stage = 'conversation';
      const conversation = await this.conversations.conversation(session.conversationId!);
      const character = await this.conversations.character(conversation.characterId);
      const { user, assistant } = await this.conversations.beginTurn(conversation.id, transcription.text);
      session.assistantId = assistant.id;
      await this.speech.attachMessage(transcription.requestRecordId, user.id);
      this.send(socket, { type: 'transcript', message: { ...user, assessment: { status: 'pending', issues: [] } } });
      this.send(socket, { type: 'assistant.start', message: assistant });
      const rows = await this.conversations.context(conversation.id, conversation.summarizedThrough);
      const context = rows.map(({ role, content }) => ({ role, content }));
      const recent = conversation.summarizedThrough && rows.length < 7
        ? (await this.conversations.context(conversation.id, 0, 7)).map(({ role, content }) => ({ role, content }))
        : context.slice(-7);
      const audit = { conversationId: conversation.id, requestId: session.requestId! };
      stage = 'llm';
      const base = buildSystemPrompt(character.systemPrompt, character.difficulty);
      const system = withSummary(base, conversation.summary, user.content, llm.contextWindow);
      try {
        for await (const delta of this.speech.reply(llm, system, context, session.abort.signal,
          { ...audit, messageId: assistant.id })) {
          content += delta;
          this.send(socket, { type: 'assistant.delta', messageId: assistant.id, text: delta });
        }
      } finally {
        this.startSummary(llm, base, conversation, rows, audit);
        this.startAssessment(llm, recent, { ...audit, messageId: user.id });
      }
      session.abort.signal.throwIfAborted();
      if (!content.trim()) throw new Error('Language model returned empty text');
      stage = 'save_reply';
      await this.conversations.updateMessage(assistant.id, { content, generationStatus: 'completed' });
      generated = true;
      this.send(socket, { type: 'assistant.completed', messageId: assistant.id, content });
      session.abort.signal.throwIfAborted();
      this.send(socket, { type: 'state', state: 'synthesizing' });
      stage = 'tts';
      const spoken = speechText(content);
      if (!spoken) throw new Error('Reply contains no speakable text');
      const audio = await this.speech.synthesize(tts, spoken, session.abort.signal,
        { requestId: session.requestId!, conversationId: conversation.id, messageId: assistant.id });
      session.abort.signal.throwIfAborted();
      stage = 'audio_output';
      if (socket.readyState !== WebSocket.OPEN) throw new Error('Disconnected');
      session.phase = 'playback';
      this.send(socket, { type: 'audio.output.start', messageId: assistant.id, mimeType: 'audio/mpeg', byteLength: audio.length });
      for (let offset = 0; offset < audio.length; offset += 64 * 1024) {
        await new Promise<void>((resolve, reject) => socket.send(audio.subarray(offset, offset + 64 * 1024),
          { binary: true }, (error) => error ? reject(error) : resolve()));
      }
      this.send(socket, { type: 'audio.output.end', messageId: assistant.id });
      session.timer = setTimeout(() => {
        this.logError(session, 'playback', new Error('Playback acknowledgement timed out'));
        void this.conversations.updateMessage(assistant.id, { playbackStatus: 'failed' })
          .catch(error => this.logError(session, 'save_playback', error))
          .finally(() => {
            this.release(session);
            this.send(socket, { type: 'error', message: 'Playback acknowledgement timed out' });
          }).catch(() => {});
      }, 180000);
    } catch (error) {
      if (session.abort.signal.aborted && session.phase !== 'closed') {
        try {
          const messageId = session.assistantId;
          if (messageId) {
            if (generated) await this.conversations.updateMessage(messageId, { playbackStatus: 'completed' });
            else await this.conversations.discardDraft(messageId);
            session.interrupted = { messageId, discarded: !generated };
          }
        } finally { this.release(session); }
        return;
      }
      if (!session.abort.signal.aborted) this.logError(session, stage, error);
      try {
        if (session.assistantId) await this.conversations.updateMessage(session.assistantId, {
          content, generationStatus: generated ? 'completed' : 'failed', playbackStatus: 'failed',
        });
      } catch (saveError) { this.logError(session, 'save_failure', saveError); }
      finally { this.release(session); }
      this.send(socket, { type: 'error', message: error instanceof HttpException ? error.message
        : error instanceof Error && /^(Speech |No speech |Language model |Synthesized )/.test(error.message)
          ? error.message : 'Voice conversation failed' });
    }
  }

  async onModuleDestroy() {
    this.shutdown.abort();
    const closing = [...this.clients.keys()].map((socket) => new Promise<void>((resolve) => {
      socket.once('close', resolve);
      socket.terminate();
    }));
    await Promise.all(closing);
    await Promise.allSettled([...this.cleanup]);
  }
}
