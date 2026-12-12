import prompt from '../config/prompts/summary.json';
import { defaultContextWindow, maxOutputTokens } from '../settings/settings.service';
import { estimate, inputBudget, summaryBudget, type Turn } from './context-window';

export function summarySystem(window = defaultContextWindow) {
  const { target, limit } = summaryBudget(window);
  return prompt.instructions.join('\n').replace('{target}', String(target)).replace('{limit}', String(limit));
}

type Row = Turn & { position: number };

export function withSummary(system: string, summary: string | null, latest: string, window?: number) {
  if (!summary) return system;
  const combined = [system, prompt.context, JSON.stringify(summary)].join('\n');
  return estimate(combined) + estimate(latest) <= inputBudget(window) ? combined : system;
}

// Only summarize complete older turns. Never advance across an omitted message.
export function summaryBatch(system: string, previous: string | null, rows: Row[], window = defaultContextWindow) {
  const fixed = estimate(system) + maxOutputTokens;
  const sizes = rows.map(row => estimate(row.content));
  let total = fixed + sizes.reduce((sum, size) => sum + size, 0);
  if (previous) total += estimate(prompt.context + JSON.stringify(previous));
  if (total < window * 0.8 || rows.length < 2) return;

  const { limit } = summaryBudget(window);
  let retained = fixed + limit + estimate(prompt.context) + sizes.at(-1)!;
  let cut = rows.length - 1;
  for (let i = cut - 1; i >= 0; i--) {
    retained += sizes[i];
    if (retained > window * 0.5) break;
    if (rows[i].role === 'user') cut = i;
  }
  if (!cut) return;
  const available = inputBudget(window, limit) - estimate(summarySystem(window));
  const messages: Turn[] = [];
  let used = estimate(JSON.stringify({ previous, messages }));
  let end = 0;
  for (let i = 0; i < cut; i++) {
    const { role, content } = rows[i];
    const message = { role, content };
    used += estimate(JSON.stringify(message)) + 1;
    if (used > available) break;
    messages.push(message);
    if (rows[i + 1].role === 'user') end = i + 1;
  }
  if (!end) throw new Error('Oldest turn exceeds the summary input budget');
  return {
    through: rows[end - 1].position,
    content: JSON.stringify({ previous, messages: messages.slice(0, end) }),
  };
}
