import { BadRequestException } from '@nestjs/common';
import { defaultContextWindow, maxOutputTokens } from '../settings/settings.service';

export type Turn = { role: 'user' | 'assistant'; content: string };

// Approximate mixed English/Chinese text locally, including message framing.
export function estimate(text: string) {
  const ascii = text.match(/[\x00-\x7f]/g)?.length ?? 0;
  return 8 + Math.ceil(ascii / 3 + (text.length - ascii) * 1.5);
}

export function summaryBudget(window = defaultContextWindow) {
  return { target: Math.round(window * 0.05), limit: Math.floor(window * 0.10) };
}

export function inputBudget(window = defaultContextWindow, output = maxOutputTokens) {
  return Math.floor((window - output) * 0.95);
}

export function fitContext(system: string, turns: Turn[], window = defaultContextWindow,
  assessment = false): Turn[] {
  const latest = turns.at(-1)!;
  const budget = inputBudget(window) - estimate(system);
  const serialize = (start: number) => JSON.stringify({
    history: turns.slice(start, -1), utterance: latest.content,
  });
  let start = turns.length - 1;
  let remaining = budget - estimate(assessment ? serialize(start) : latest.content);
  if (remaining < 0) {
    throw new BadRequestException('上下文窗口不足，请缩短提示词或本次发言，或检查模型的上下文窗口设置。');
  }
  for (let i = start - 1; i >= 0; i--) {
    remaining -= estimate(turns[i].content);
    if (remaining < 0) break;
    if (turns[i].role !== 'user') continue;
    if (assessment && estimate(serialize(i)) > budget) break;
    start = i;
  }
  return assessment ? [{ role: 'user', content: serialize(start) }] : turns.slice(start);
}
