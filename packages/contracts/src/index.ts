export type Difficulty = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

export interface Character {
  difficulty: Difficulty | null;
  id: number;
  name: string;
  systemPrompt: string;
}

export interface SpeakingIssue {
  id: number;
  type: 'grammar' | 'vocabulary' | 'naturalness' | 'clarity';
  category: string;
  label: string;
  original: string;
  replacement: string;
  explanation: string;
  correctedSentence: string;
}

export interface Assessment {
  status: 'pending' | 'completed' | 'error';
  issues: SpeakingIssue[];
}

export interface Message {
  assessment?: Assessment;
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
  contextWindow?: number;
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
  | { type: 'assessment'; messageId: number; assessment: Assessment }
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
