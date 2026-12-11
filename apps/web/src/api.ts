export interface Character {
  id: number;
  name: string;
  systemPrompt: string;
}
export interface Message {
  id: number;
  position: number;
  role: "user" | "assistant";
  content: string;
  generationStatus: string;
  playbackStatus: string | null;
}
export type ServiceKey = "llm" | "asr" | "tts";
export interface ServiceConfig {
  baseURL: string;
  model: string;
  voice?: string;
  hasApiKey: boolean;
}
export type Settings = Record<ServiceKey, ServiceConfig | null>;

export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const result = await response.json();
  if (!response.ok) {
    const message = Array.isArray(result.message)
      ? result.message
          .map((issue: { message?: string }) =>
            typeof issue === "string" ? issue : issue.message,
          )
          .join("；")
      : result.message;
    throw new Error(message || `请求失败（${response.status}）`);
  }
  return result;
}
