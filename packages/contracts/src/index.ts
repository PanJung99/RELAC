export interface Character {
  id: number;
  name: string;
  systemPrompt: string;
}

export interface Message {
  id: number;
  position: number;
  role: 'user' | 'assistant';
  content: string;
  generationStatus: string;
  playbackStatus: string | null;
}

export type ServiceKey = 'llm' | 'asr' | 'tts';
export interface ServiceConfig {
  baseURL: string;
  model: string;
  voice?: string;
  hasApiKey: boolean;
}
export type Settings = Record<ServiceKey, ServiceConfig | null>;

export interface ServerInstance {
  application: 'relac';
  protocolVersion: 1;
  instanceId: string;
  name: string;
}

export type ServerEvent =
  | { type: 'connected' }
  | { type: 'session.ready'; conversation: { id: number } }
  | { type: 'audio.ready' }
  | { type: 'turn.interrupted'; messageId?: number; discarded?: boolean }
  | { type: 'transcript' | 'assistant.start'; message: Message }
  | { type: 'assistant.delta'; messageId: number; text: string }
  | { type: 'assistant.completed'; messageId: number; content: string }
  | { type: 'state'; state: 'transcribing' | 'synthesizing' }
  | { type: 'audio.output.start'; messageId: number; mimeType: string; byteLength: number }
  | { type: 'audio.output.end' | 'turn.completed'; messageId: number }
  | { type: 'error'; message: string };
