import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  version: integer('version').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const characters = pgTable('characters', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  name: text('name').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const conversations = pgTable('conversations', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  characterId: integer('character_id').notNull()
    .references(() => characters.id, { onDelete: 'restrict' }),
  title: text('title'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
}, (table) => [
  index('conversations_updated_at_idx').on(table.updatedAt),
]);

export type MessageRole = 'user' | 'assistant';
export type GenerationStatus = 'generating' | 'completed' | 'failed';
export type PlaybackStatus = 'not_started' | 'playing' | 'completed' | 'failed';

export const messages = pgTable('messages', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  conversationId: integer('conversation_id').notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  role: text('role').$type<MessageRole>().notNull(),
  content: text('content').notNull(),
  generationStatus: text('generation_status').$type<GenerationStatus>().notNull(),
  playbackStatus: text('playback_status').$type<PlaybackStatus>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
}, (table) => [
  unique('messages_conversation_position_unique').on(table.conversationId, table.position),
  check('messages_position_check', sql`${table.position} >= 1`),
  check('messages_role_check', sql`${table.role} IN ('user', 'assistant')`),
  check('messages_generation_status_check',
    sql`${table.generationStatus} IN ('generating', 'completed', 'failed')`),
  check('messages_playback_status_check',
    sql`${table.playbackStatus} IN ('not_started', 'playing', 'completed', 'failed')`),
  check('messages_role_status_check', sql`
    (${table.role} = 'user' AND ${table.generationStatus} = 'completed'
      AND ${table.playbackStatus} IS NULL)
    OR (${table.role} = 'assistant' AND ${table.playbackStatus} IS NOT NULL)
  `),
]);

export const modelRequests = pgTable('model_requests', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  requestId: text('request_id').notNull(),
  kind: text('kind').$type<'llm' | 'asr' | 'tts'>().notNull(),
  conversationId: integer('conversation_id').notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  messageId: integer('message_id')
    .references(() => messages.id, { onDelete: 'cascade' }),
  baseURL: text('base_url').notNull(),
  model: text('model').notNull(),
  status: text('status').$type<'pending' | 'completed' | 'error'>().notNull(),
  request: jsonb('request').notNull(),
  response: jsonb('response').$type<unknown>(),
  error: jsonb('error'),
  finishReason: text('finish_reason'),
  inputQuantity: numeric('input_quantity', { precision: 24, scale: 6, mode: 'number' }),
  inputUnit: text('input_unit'),
  outputQuantity: numeric('output_quantity', { precision: 24, scale: 6, mode: 'number' }),
  outputUnit: text('output_unit'),
  cachedInputQuantity: numeric('cached_input_quantity', { precision: 24, scale: 6, mode: 'number' }),
  rawUsage: jsonb('raw_usage'),
  durationMs: integer('duration_ms'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  firstChunkAt: timestamp('first_chunk_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (table) => [
  index('model_requests_request_id_idx').on(table.requestId),
  index('model_requests_message_id_idx').on(table.messageId),
  index('model_requests_created_at_idx').on(table.createdAt),
  check('model_requests_kind_check', sql`${table.kind} IN ('llm', 'asr', 'tts')`),
  check('model_requests_status_check', sql`${table.status} IN ('pending', 'completed', 'error')`),
  check('model_requests_input_check', sql`${table.inputQuantity} IS NULL OR
    (${table.inputQuantity} >= 0 AND ${table.inputQuantity} < 'Infinity'::numeric AND ${table.inputUnit} IS NOT NULL)`),
  check('model_requests_output_check', sql`${table.outputQuantity} IS NULL OR
    (${table.outputQuantity} >= 0 AND ${table.outputQuantity} < 'Infinity'::numeric AND ${table.outputUnit} IS NOT NULL)`),
  check('model_requests_cached_input_check', sql`${table.cachedInputQuantity} IS NULL OR
    (${table.cachedInputQuantity} >= 0 AND ${table.inputQuantity} IS NOT NULL AND ${table.cachedInputQuantity} <= ${table.inputQuantity})`),
]);
