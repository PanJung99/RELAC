import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService } from '../database/database.service';
import { settings } from '../database/schema';

export const serviceKeys = ['llm', 'asr', 'tts'] as const;
export type ServiceKey = typeof serviceKeys[number];
const configSchema = z.object({
  baseURL: z.url().refine((value) => /^https?:\/\//.test(value), 'Use HTTP or HTTPS'),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().max(4096).optional(),
  voice: z.string().trim().max(200).optional(),
}).strict();
export const defaultContextWindow = 32768;
export const maxOutputTokens = 2048;
const llmSchema = configSchema.extend({
  contextWindow: z.number().int().gt(maxOutputTokens).default(defaultContextWindow),
});
export type ServiceConfig = z.infer<typeof configSchema> & { contextWindow?: number };

function parseConfig(key: string, input: unknown): ServiceConfig {
  return parseBody<ServiceConfig>(key === 'llm' ? llmSchema : configSchema, input);
}

export function parseBody<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequestException(result.error.issues);
  return result.data;
}

@Injectable()
export class SettingsService {
  constructor(private readonly database: DatabaseService) {}

  private key(value: string): ServiceKey {
    if (!serviceKeys.includes(value as ServiceKey)) throw new BadRequestException('Unknown settings category');
    return value as ServiceKey;
  }

  async get(key: string): Promise<ServiceConfig | null> {
    this.key(key);
    const [row] = await this.database.db.select().from(settings).where(eq(settings.key, key));
    return row ? parseConfig(key, row.value) : null;
  }

  async publicConfig(key: string) {
    const config = await this.get(key);
    if (!config) return null;
    const { apiKey, ...rest } = config;
    return { ...rest, hasApiKey: Boolean(apiKey) };
  }

  async save(key: string, body: unknown) {
    this.key(key);
    const config = parseConfig(key, body);
    if (key === 'tts' && !config.voice) throw new BadRequestException('TTS voice is required');
    if (config.apiKey === undefined) config.apiKey = (await this.get(key))?.apiKey;
    await this.database.db.insert(settings).values({ key, value: config, version: 1, updatedAt: new Date() })
      .onConflictDoUpdate({ target: settings.key, set: { value: config, version: 1, updatedAt: new Date() } });
    return this.publicConfig(key);
  }

  async require(key: ServiceKey): Promise<ServiceConfig> {
    const config = await this.get(key);
    if (!config) throw new ServiceUnavailableException(`${key} is not configured`);
    return config;
  }
}
