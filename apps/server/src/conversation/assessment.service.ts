import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import prompt from '../config/prompts/assessment.json';
import categories from '../config/prompts/assessment-categories.json';
import { DatabaseService } from '../database/database.service';
import { speakingAssessments, speakingIssues } from '../database/schema';
import { ServiceConfig } from '../settings/settings.service';
import { SpeechProviderService } from './speech-provider.service';

const system = JSON.stringify({ ...prompt, categories });
const field = z.string().trim().min(1);
type Issue = Omit<typeof speakingIssues.$inferSelect, 'id' | 'assessmentId'>;
const resultSchema = z.object({
  issues: z.array(z.object({
    type: z.enum(Object.keys(categories) as [Issue['type'], ...Issue['type'][]]),
    category: field, original: field, replacement: field, explanation: field, correctedSentence: field,
  }).strict()),
}).strict();

export function parseAssessment(text: string, utterance: string): Issue[] {
  const json = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  const { issues } = resultSchema.parse(JSON.parse(json));
  return issues.map(issue => {
    if (!Object.hasOwn(categories[issue.type], issue.category) ||
        !utterance.includes(issue.original) || issue.original === issue.replacement) {
      throw new Error('Invalid assessment category or correction');
    }
    return { ...issue, category: issue.category as Issue['category'] };
  });
}

export function presentIssue({ assessmentId, ...issue }: typeof speakingIssues.$inferSelect) {
  const group: Record<string, string> = categories[issue.type];
  return { ...issue, label: group[issue.category] };
}

@Injectable()
export class AssessmentService implements OnModuleInit {
  private readonly logger = new Logger(AssessmentService.name);
  constructor(private readonly database: DatabaseService, private readonly speech: SpeechProviderService) {}

  async onModuleInit() {
    await this.database.db.update(speakingAssessments).set({ status: 'error', completedAt: new Date() })
      .where(eq(speakingAssessments.status, 'pending'));
  }

  async assess(llm: ServiceConfig, context: { role: 'user' | 'assistant'; content: string }[],
    audit: { requestId: string; conversationId: number; messageId: number }, signal: AbortSignal) {
    const db = this.database.db;
    const [row] = await db.insert(speakingAssessments).values({ messageId: audit.messageId }).returning();
    try {
      const utterance = context.at(-1)!.content;
      let text = '';
      for await (const delta of this.speech.reply(llm, system, context.slice(-7), signal, audit, 'assessment')) {
        text += delta;
      }
      const issues = parseAssessment(text, utterance);
      const saved = await db.transaction(async tx => {
        const rows = issues.length ? await tx.insert(speakingIssues)
          .values(issues.map(issue => ({ ...issue, assessmentId: row.id }))).returning() : [];
        await tx.update(speakingAssessments).set({ status: 'completed', completedAt: new Date() })
          .where(eq(speakingAssessments.id, row.id));
        return rows;
      });
      return { status: 'completed', issues: saved.map(presentIssue) };
    } catch (error) {
      this.logger.error({ ...audit, error: error instanceof Error ? error.message : 'Assessment failed' });
      await db.update(speakingAssessments).set({ status: 'error', completedAt: new Date() })
        .where(eq(speakingAssessments.id, row.id));
      return { status: 'error', issues: [] };
    }
  }
}
