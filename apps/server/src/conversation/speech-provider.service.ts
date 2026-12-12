import { Injectable, OnModuleInit } from '@nestjs/common';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { LanguageModelUsage, RetryError, streamText } from 'ai';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { modelRequests } from '../database/schema';
import { fitContext, summaryBudget } from './context-window';
import { maxOutputTokens, ServiceConfig } from '../settings/settings.service';
import { serializeError } from './diagnostics';
import { tokenUsage, transcriptionUsage } from './model-usage';

interface AuditContext { requestId: string; conversationId: number; messageId?: number }
interface RequestRecord { id: number; createdAt: Date }

@Injectable()
export class SpeechProviderService implements OnModuleInit {
  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() {
    await this.database.db.update(modelRequests).set({ status: 'error', completedAt: new Date(),
      error: { message: 'Server stopped before the model request finished' },
    }).where(eq(modelRequests.status, 'pending'));
  }

  private async beginRequest(kind: 'llm' | 'asr' | 'tts', config: ServiceConfig,
    audit: AuditContext, request: unknown, usage: Partial<typeof modelRequests.$inferInsert> = {}) {
    const [record] = await this.database.db.insert(modelRequests).values({
      ...audit, ...usage, kind, baseURL: config.baseURL, model: config.model,
      status: 'pending', createdAt: new Date(), request,
    }).returning({ id: modelRequests.id, createdAt: modelRequests.createdAt });
    return record;
  }

  private async finishRequest(record: RequestRecord, patch: Partial<typeof modelRequests.$inferInsert>) {
    const completedAt = new Date();
    await this.database.db.update(modelRequests).set({
      ...patch, completedAt, durationMs: completedAt.getTime() - record.createdAt.getTime(),
    }).where(eq(modelRequests.id, record.id));
  }

  async attachMessage(recordId: number, messageId: number) {
    await this.database.db.update(modelRequests).set({ messageId }).where(eq(modelRequests.id, recordId));
  }

  private async responseError(response: Response, message: string, config: ServiceConfig) {
    const error = new Error(message, { cause: {
      statusCode: response.status, responseBody: await response.text(),
    } });
    return new Error(message, { cause: serializeError(error, config.apiKey) });
  }
  private endpoint(config: ServiceConfig, path: string) {
    return `${config.baseURL.replace(/\/+$/, '')}/${path}`;
  }

  private headers(config: ServiceConfig): Record<string, string> {
    return config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {};
  }

  async transcribe(config: ServiceConfig, audio: Buffer, mimeType: string, signal: AbortSignal, audit: AuditContext) {
    const record = await this.beginRequest('asr', config, audit,
      { model: config.model, mimeType, byteLength: audio.length });
    let result: Record<string, unknown> | undefined;
    let usage: ReturnType<typeof transcriptionUsage> | undefined;
    try {
      const extension = ({ 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
        'audio/x-wav': 'wav', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3' } as Record<string, string>)[mimeType.split(';')[0]];
      const form = new FormData();
      form.set('model', config.model);
      form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `speech.${extension}`);
      const response = await fetch(this.endpoint(config, 'audio/transcriptions'), {
        method: 'POST', headers: this.headers(config), body: form,
        signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      });
      if (!response.ok) throw await this.responseError(response, 'Speech recognition service failed', config);
      result = await response.json() as Record<string, unknown>;
      usage = transcriptionUsage(result);
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('No speech was recognized');
      await this.finishRequest(record, { status: 'completed', response: result, ...usage });
      return { text: result.text.trim(), requestRecordId: record.id };
    } catch (error) {
      await this.finishRequest(record, { status: 'error', response: result, ...usage,
        error: serializeError(error, config.apiKey) });
      throw error;
    }
  }

  async *reply(config: ServiceConfig, system: string,
    messages: { role: 'user' | 'assistant'; content: string }[], signal: AbortSignal,
    audit: AuditContext, purpose: 'conversation' | 'assessment' | 'summary' = 'conversation') {
    const options = {
      system,
      messages: purpose === 'summary' ? messages : fitContext(system, messages, config.contextWindow, purpose === 'assessment'),
      maxOutputTokens: purpose === 'summary' ? summaryBudget(config.contextWindow).limit : maxOutputTokens,
      maxRetries: 2,
    };
    const record = await this.beginRequest('llm', config, audit,
      { purpose, model: config.model, ...options },
      { inputUnit: 'token', outputUnit: 'token' });
    let response = '';
    let firstChunkAt: Date | undefined;
    let finishReason: string | undefined;
    let usage: LanguageModelUsage | undefined;
    let failure: unknown;
    const save = async () => {
      await this.finishRequest(record, {
        status: failure ? 'error' : 'completed', response,
        error: failure ? serializeError(failure, config.apiKey) : null,
        finishReason, ...tokenUsage(usage as Record<string, unknown> | undefined),
        rawUsage: usage, firstChunkAt,
      });
    };
    let result: ReturnType<typeof streamText>;
    try {
      const provider = createOpenAICompatible({ name: 'relac', baseURL: config.baseURL.replace(/\/+$/, ''), apiKey: config.apiKey });
      result = streamText({
        model: provider(config.model), ...options,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
        onError: () => {},
      });
    } catch (error) {
      failure = error;
      await save();
      throw new Error('Language model service failed', { cause: serializeError(error, config.apiKey) });
    }
    const [consumer, auditStream] = result.fullStream.tee();
    // 独立读取模型流，业务处理退出后仍能保存模型结果。
    const persisted = (async () => {
      const reader = auditStream.getReader();
      try {
        while (true) {
          const { done, value: part } = await reader.read();
          if (done) break;
          if (part.type === 'text-delta') {
            if (part.text && !firstChunkAt) firstChunkAt = new Date();
            response += part.text;
          }
          if (part.type === 'error') failure = RetryError.isInstance(part.error) ? part.error.lastError : part.error;
          if (part.type === 'abort') failure = new Error('Language model request stopped');
          if (part.type === 'finish') { finishReason = part.finishReason; usage = part.totalUsage; }
        }
        if (!failure && purpose === 'summary' && finishReason !== 'stop')
          failure = new Error('Summary did not finish normally');
        if (!failure && !response.trim()) failure = new Error('Language model returned empty text');
        if (!failure && finishReason === 'error') failure = new Error('Language model service failed');
      } catch (error) { failure = error; }
      finally { reader.releaseLock(); }
      await save();
    })();
    // 立即处理拒绝，避免消费者仍在读取时出现未处理的 Promise 拒绝。
    void persisted.catch(() => {});
    const reader = consumer.getReader();
    try {
      while (true) {
        const { done, value: part } = await reader.read();
        if (done) break;
        if (part.type === 'text-delta') yield part.text;
      }
      await persisted;
      if (failure) throw failure;
    } catch (error) {
      throw new Error(error instanceof Error && error.message === 'Language model returned empty text'
        ? error.message : 'Language model service failed', { cause: serializeError(error, config.apiKey) });
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
      await persisted;
    }
  }

  async synthesize(config: ServiceConfig, input: string, signal: AbortSignal, audit: AuditContext) {
    const request = { model: config.model, voice: config.voice, input, response_format: 'mp3' };
    const record = await this.beginRequest('tts', config, audit, request,
      { inputQuantity: Array.from(input).length, inputUnit: 'character' });
    let metadata: { mimeType: string; byteLength: number } | undefined;
    try {
      const response = await fetch(this.endpoint(config, 'audio/speech'), {
        method: 'POST',
        headers: { ...this.headers(config), 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      });
      if (!response.ok || !response.body) throw await this.responseError(response, 'Speech synthesis service failed', config);
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      metadata = { mimeType: response.headers.get('content-type') ?? 'audio/mpeg', byteLength: 0 };
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          metadata.byteLength = size;
          if (size > 20 * 1024 * 1024) throw new Error('Synthesized audio is too large');
          chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel(); }
      if (!size) throw new Error('Speech synthesis returned empty audio');
      await this.finishRequest(record, { status: 'completed', response: metadata });
      return Buffer.concat(chunks);
    } catch (error) {
      await this.finishRequest(record, { status: 'error', response: metadata,
        error: serializeError(error, config.apiKey) });
      throw error;
    }
  }
}
