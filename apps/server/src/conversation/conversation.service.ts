import { ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gt, inArray, lt, max, ne, or } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { characters, conversations, messages, modelRequests, speakingAssessments, speakingIssues } from '../database/schema';
import { presentIssue } from './assessment.service';

@Injectable()
export class ConversationService implements OnModuleInit {
  private readonly active = new Set<number>();
  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() {
    await this.database.db.update(messages).set({ generationStatus: 'failed', updatedAt: new Date() })
      .where(eq(messages.generationStatus, 'generating'));
    await this.database.db.update(messages).set({ playbackStatus: 'failed', updatedAt: new Date() })
      .where(and(eq(messages.role, 'assistant'), ne(messages.playbackStatus, 'completed')));
  }

  acquire(id: number) {
    if (this.active.has(id)) throw new ConflictException('Conversation is busy');
    this.active.add(id);
  }
  release(id: number) { this.active.delete(id); }

  async character(id: number) {
    const [row] = await this.database.db.select().from(characters).where(eq(characters.id, id));
    if (!row) throw new NotFoundException('Character not found');
    return row;
  }

  async conversation(id: number) {
    const [row] = await this.database.db.select().from(conversations).where(eq(conversations.id, id));
    if (!row) throw new NotFoundException('Conversation not found');
    return row;
  }

  async resume(characterId: number) {
    await this.character(characterId);
    return this.database.db.transaction(async (tx) => {
      const [existing] = await tx.select().from(conversations)
        .where(eq(conversations.characterId, characterId)).orderBy(desc(conversations.id)).limit(1);
      if (existing) return existing;
      const [created] = await tx.insert(conversations).values({ characterId, updatedAt: new Date() }).returning();
      return created;
    });
  }

  async list(characterId?: number) {
    return this.database.db.select().from(conversations)
      .where(characterId === undefined ? undefined : eq(conversations.characterId, characterId))
      .orderBy(desc(conversations.updatedAt)).limit(100);
  }

  async history(id: number, before?: number, limit = 50) {
    await this.conversation(id);
    const rows = await this.database.db.select().from(messages)
      .where(and(eq(messages.conversationId, id), before === undefined ? undefined : lt(messages.position, before)))
      .orderBy(desc(messages.position)).limit(limit);
    const ids = rows.filter(row => row.role === 'user').map(row => row.id);
    if (!ids.length) return rows.reverse();
    const feedback = await this.database.db.select({
      messageId: speakingAssessments.messageId, status: speakingAssessments.status, issue: speakingIssues,
    }).from(speakingAssessments)
      .leftJoin(speakingIssues, eq(speakingIssues.assessmentId, speakingAssessments.id))
      .where(inArray(speakingAssessments.messageId, ids)).orderBy(speakingIssues.id);
    const assessments = new Map<number, { status: string; issues: ReturnType<typeof presentIssue>[] }>();
    for (const { messageId, status, issue } of feedback) {
      const assessment = assessments.get(messageId) ?? { status, issues: [] };
      if (issue) assessment.issues.push(presentIssue(issue));
      assessments.set(messageId, assessment);
    }
    return rows.reverse().map(row => ({ ...row, assessment: assessments.get(row.id) }));
  }

  async remove(id: number) {
    this.acquire(id);
    try {
      await this.conversation(id);
      await this.database.db.delete(conversations).where(eq(conversations.id, id));
      return { deleted: true };
    } finally { this.release(id); }
  }

  async beginTurn(id: number, content: string) {
    return this.database.db.transaction(async (tx) => {
      const [last] = await tx.select({ position: max(messages.position) }).from(messages)
        .where(eq(messages.conversationId, id));
      const position = (last.position ?? 0) + 1;
      const now = new Date();
      const [user, assistant] = await tx.insert(messages).values([
        { conversationId: id, position, role: 'user', content, generationStatus: 'completed', updatedAt: now },
        { conversationId: id, position: position + 1, role: 'assistant', content: '',
          generationStatus: 'generating', playbackStatus: 'not_started', updatedAt: now },
      ]).returning();
      await tx.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, id));
      return { user, assistant };
    });
  }

  async discardDraft(id: number) {
    await this.database.db.transaction(async tx => {
      await tx.update(modelRequests).set({ messageId: null }).where(eq(modelRequests.messageId, id));
      await tx.delete(messages).where(and(eq(messages.id, id), eq(messages.generationStatus, 'generating')));
    });
  }

  async saveSummary(id: number, previous: number, through: number, summary: string) {
    const saved = await this.database.db.update(conversations).set({ summary, summarizedThrough: through })
      .where(and(eq(conversations.id, id), eq(conversations.summarizedThrough, previous)))
      .returning({ id: conversations.id });
    return saved.length > 0;
  }

  async context(id: number, after: number, limit?: number) {
    const query = this.database.db.select({
      role: messages.role, content: messages.content, position: messages.position,
    }).from(messages).where(and(
      gt(messages.position, after),
      eq(messages.conversationId, id), eq(messages.generationStatus, 'completed'),
      or(eq(messages.role, 'user'), eq(messages.playbackStatus, 'completed')),
    )).orderBy(desc(messages.position));
    return (await (limit ? query.limit(limit) : query)).reverse();
  }

  async updateMessage(id: number, patch: Partial<Pick<typeof messages.$inferInsert,
    'content' | 'generationStatus' | 'playbackStatus'>>) {
    return this.database.db.transaction(async (tx) => {
      const [row] = await tx.update(messages).set({ ...patch, updatedAt: new Date() })
        .where(eq(messages.id, id)).returning();
      if (!row) throw new NotFoundException('Message not found');
      await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, row.conversationId));
      return row;
    });
  }
}
