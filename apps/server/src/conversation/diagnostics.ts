// 保留上游错误细节，不记录请求头或音频。
export function serializeError(error: unknown, secret?: string, depth = 0): Record<string, unknown> {
  const clean = (value: unknown) => {
    const text = String(value);
    return (secret ? text.split(secret).join('[REDACTED]') : text)
      .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]').slice(0, 16384);
  };
  if (!error || typeof error !== 'object') return { message: clean(error) };
  const source = error as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const field of ['name', 'message', 'stack', 'code', 'statusCode', 'responseBody']) {
    if (source[field] !== undefined) result[field] = typeof source[field] === 'number'
      ? source[field] : clean(source[field]);
  }
  if (source.cause !== undefined && depth < 4) result.cause = serializeError(source.cause, secret, depth + 1);
  return Object.keys(result).length ? result : { message: clean(error) };
}
