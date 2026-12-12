require('reflect-metadata');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { NestFactory } = require('@nestjs/core');
const { eq, sql } = require('drizzle-orm');
const { characters, conversations, messages, settings, speakingAssessments, speakingIssues } = require('../dist/database/schema');
const { DATABASE_DIRECTORY } = require('../dist/database/database-directory');
const { DatabaseModule } = require('../dist/database/database.module');
const { DatabaseService } = require('../dist/database/database.service');

test('migrates on startup, supports vectors, and persists data across restarts', {
  timeout: 30000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'relac-database-'));
  let app;
  const open = () => NestFactory.createApplicationContext({
    module: DatabaseModule,
    providers: [{ provide: DATABASE_DIRECTORY, useValue: directory }],
  }, { logger: false, abortOnError: false });

  try {
    app = await open();
    let db = app.get(DatabaseService).db;

    const vector = await db.execute(sql`
      SELECT '[1,2,3]'::vector <-> '[1,2,4]'::vector AS distance
    `);
    assert.equal(vector.rows[0].distance, 1);

    const now = new Date();
    await db.insert(settings).values({
      key: 'llm', value: { model: 'test-model' }, version: 1, updatedAt: now,
    });
    const [character] = await db.insert(characters).values({
      name: 'Test', systemPrompt: 'Chat naturally.', updatedAt: now,
    }).returning();
    const [conversation] = await db.insert(conversations).values({
      characterId: character.id, updatedAt: now,
    }).returning();
    const userMessage = {
      conversationId: conversation.id, position: 1, role: 'user',
      content: 'Hello, RELAC!', generationStatus: 'completed', updatedAt: now,
    };
    const [user] = await db.insert(messages).values(userMessage).returning();
    const [assistant] = await db.insert(messages).values({
      ...userMessage, position: 2, role: 'assistant', content: 'Hello!',
      generationStatus: 'generating', playbackStatus: 'playing',
    }).returning();
    const rejectsWith = (code) => (error) => (error.cause?.code ?? error.code) === code;
    await assert.rejects(db.insert(speakingAssessments).values({ messageId: assistant.id }), rejectsWith('23503'));
    const [clean] = await db.insert(speakingAssessments).values({
      messageId: user.id, status: 'completed', completedAt: now,
    }).returning();
    await assert.rejects(db.insert(speakingAssessments).values({ messageId: user.id }), rejectsWith('23505'));
    await assert.rejects(db.insert(messages).values(userMessage), rejectsWith('23505'));
    await assert.rejects(db.insert(messages).values({
      ...userMessage, position: 3, generationStatus: 'invalid',
    }), rejectsWith('23514'));
    await assert.rejects(db.insert(messages).values({
      ...userMessage, position: 0,
    }), rejectsWith('23514'));
    await assert.rejects(db.insert(messages).values({
      ...userMessage, position: 3, playbackStatus: 'playing',
    }), rejectsWith('23514'));
    await assert.rejects(db.insert(messages).values({
      ...userMessage, position: 3, role: 'assistant',
    }), rejectsWith('23514'));
    await assert.rejects(db.delete(characters).where(eq(characters.id, character.id)),
      rejectsWith('23001'));
    await app.close();
    app = undefined;

    app = await open();
    db = app.get(DatabaseService).db;
    assert.deepEqual(await db.select({ content: messages.content }).from(messages)
      .where(eq(messages.conversationId, conversation.id)).orderBy(messages.position), [
      { content: 'Hello, RELAC!' }, { content: 'Hello!' },
    ]);
    assert.deepEqual((await db.select().from(settings))[0].value, { model: 'test-model' });

    const migrations = await db.execute(sql`
      SELECT count(*)::integer AS count FROM drizzle.__drizzle_migrations
    `);
    assert.equal(migrations.rows[0].count, require('../src/database/migrations/meta/_journal.json').entries.length);
    assert.equal((await db.select().from(characters))[0].difficulty, null);
    assert.equal((await db.select().from(speakingAssessments))[0].id, clean.id);
    assert.deepEqual(await db.select().from(speakingIssues), []);
    const [next] = await db.insert(messages).values({
      ...userMessage, position: 3, content: 'He make a party yesterday.',
    }).returning();
    const [assessment] = await db.insert(speakingAssessments).values({
      messageId: next.id, status: 'completed', completedAt: now,
    }).returning();
    const issue = {
      assessmentId: assessment.id, type: 'grammar', category: 'tense',
      original: 'make', replacement: 'held', explanation: 'Use the past tense.',
      correctedSentence: 'He held a party yesterday.',
    };
    await assert.rejects(db.insert(speakingIssues).values({ ...issue, category: 'collocation' }), rejectsWith('23514'));
    await db.insert(speakingIssues).values([issue, {
      ...issue, type: 'naturalness', category: 'collocation', original: 'make a party',
      replacement: 'held a party', explanation: 'Use hold or throw with party.',
    }]);
    assert.equal((await db.select().from(speakingIssues)).length, 2);
    await db.delete(conversations).where(eq(conversations.id, conversation.id));
    assert.deepEqual(await db.select().from(speakingAssessments), []);
    assert.deepEqual(await db.select().from(speakingIssues), []);
    assert.deepEqual(await db.select().from(messages), []);
    await db.delete(characters).where(eq(characters.id, character.id));
  } finally {
    if (app) await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
