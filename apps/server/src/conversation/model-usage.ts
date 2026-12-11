type UsageObject = Record<string, unknown>;
const object = (value: unknown): UsageObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as UsageObject : undefined;
const quantity = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
    ? value : undefined;
const tokens = (value: unknown): number | undefined => {
  const result = quantity(value);
  return result !== undefined && Number.isSafeInteger(result) ? result : undefined;
};

export function tokenUsage(usage: UsageObject | undefined) {
  const inputQuantity = tokens(usage?.inputTokens ?? usage?.input_tokens ?? usage?.prompt_tokens);
  const outputQuantity = tokens(usage?.outputTokens ?? usage?.output_tokens ?? usage?.completion_tokens);
  const details = object(usage?.inputTokenDetails ?? usage?.input_tokens_details
    ?? usage?.input_token_details ?? usage?.prompt_tokens_details);
  const cached = tokens(details?.cacheReadTokens ?? details?.cached_tokens ?? usage?.prompt_cache_hit_tokens);
  return {
    inputQuantity, inputUnit: 'token', outputQuantity, outputUnit: 'token',
    cachedInputQuantity: cached !== undefined && inputQuantity !== undefined && cached <= inputQuantity
      ? cached : undefined,
  };
}

export function transcriptionUsage(response: UsageObject) {
  const raw = object(response.usage);
  const normalized = tokenUsage(raw);
  if (raw?.type === 'tokens' || normalized.inputQuantity !== undefined || normalized.outputQuantity !== undefined)
    return { ...normalized, rawUsage: raw };
  // 上游明确报告的音频秒数；请求耗时不能当作音频时长。
  const seconds = quantity(raw?.audio_duration ?? raw?.seconds ?? response.duration);
  return { inputQuantity: seconds, inputUnit: seconds === undefined ? undefined : 'second',
    rawUsage: raw ?? (seconds === undefined ? undefined : { duration: response.duration }) };
}
