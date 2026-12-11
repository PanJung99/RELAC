const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { vector } = require('@electric-sql/pglite-pgvector');
const { drizzle } = require('drizzle-orm/pglite');
const { migrate } = require('drizzle-orm/pglite/migrator');
const { tokenUsage, transcriptionUsage } = require('../dist/conversation/model-usage');

test('normalizes reported usage without treating missing values as zero', () => {
  assert.deepEqual(tokenUsage({ inputTokens: 20, outputTokens: 10,
    inputTokenDetails: { cacheReadTokens: 5 } }), {
    inputQuantity: 20, inputUnit: 'token', outputQuantity: 10, outputUnit: 'token', cachedInputQuantity: 5,
  });
  assert.equal(tokenUsage({ prompt_tokens: 20, prompt_cache_hit_tokens: 0 }).cachedInputQuantity, 0);
  assert.equal(tokenUsage({ inputTokens: 20, inputTokenDetails: { cacheReadTokens: 21 } }).cachedInputQuantity, undefined);
  assert.equal(tokenUsage({ inputTokens: -1, outputTokens: 1.5 }).inputQuantity, undefined);
  assert.equal(tokenUsage({ inputTokens: -1, outputTokens: 1.5 }).outputQuantity, undefined);
  for (const response of [{ usage: { audio_duration: 1.25 } }, { usage: { seconds: 1.25 } }, { duration: 1.25 }]) {
    const result = transcriptionUsage(response);
    assert.equal(result.inputQuantity, 1.25);
    assert.equal(result.inputUnit, 'second');
  }
  assert.equal(transcriptionUsage({ text: 'Hello' }).inputQuantity, undefined);
  assert.equal(transcriptionUsage({ duration: -1 }).inputQuantity, undefined);
  const audioTokens = transcriptionUsage({ usage: { type: 'tokens', input_tokens: 10, output_tokens: 3 } });
  assert.equal(audioTokens.inputQuantity, 10);
  assert.equal(audioTokens.outputQuantity, 3);
  assert.equal(audioTokens.inputUnit, 'token');
});

test('stores model requests and aggregates ordinary usage columns', {
  timeout: 30000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'relac-model-usage-'));
  const migrationsFolder = join(__dirname, '../dist/database/migrations');
  const client = new PGlite(join(directory, 'database'), { extensions: { vector } });
  try {
    const db = drizzle(client);
    await migrate(db, { migrationsFolder });
    await client.exec(`
      INSERT INTO characters (name, system_prompt, updated_at) VALUES ('Ada', 'Hello', now());
      INSERT INTO conversations (character_id, updated_at) VALUES (1, now());
      INSERT INTO messages (conversation_id, position, role, content, generation_status, playback_status, updated_at)
      VALUES (1, 1, 'assistant', 'Hello', 'completed', 'completed', now());
      INSERT INTO model_requests (request_id, kind, conversation_id, message_id, base_url, model, status,
        request, response, input_quantity, input_unit, output_quantity, output_unit,
        cached_input_quantity, raw_usage, created_at, completed_at)
      VALUES ('test-call', 'llm', 1, 1, 'http://localhost/v1', 'test-model', 'completed',
        '{"system":"Hello"}', '"Hello"', 100, 'token', 30, 'token', 25,
        '{"outputTokenDetails":{"reasoningTokens":4}}', now(), now());
    `);
    const [record] = (await client.query('SELECT * FROM model_requests')).rows;
    assert.equal(record.id, 1);
    assert.equal(record.kind, 'llm');
    assert.equal(record.response, 'Hello');
    assert.equal(Number(record.input_quantity), 100);
    assert.equal(record.input_unit, 'token');
    assert.equal(Number(record.output_quantity), 30);
    assert.equal(Number(record.cached_input_quantity), 25);
    assert.equal(record.raw_usage.outputTokenDetails.reasoningTokens, 4);

    const [asr] = (await client.query(`INSERT INTO model_requests
      (request_id, kind, conversation_id, base_url, model, status, request, input_quantity, input_unit, created_at)
      VALUES ('test-call', 'asr', 1, 'http://localhost/v1', 'asr', 'completed', '{}', 1.25, 'second', now())
      RETURNING id`)).rows;
    assert.equal(asr.id, 2);
    const totals = (await client.query(`SELECT input_unit, sum(input_quantity) AS total
      FROM model_requests GROUP BY input_unit ORDER BY input_unit`)).rows;
    assert.deepEqual(totals.map(row => ({ unit: row.input_unit, total: Number(row.total) })), [
      { unit: 'second', total: 1.25 }, { unit: 'token', total: 100 },
    ]);
    await assert.rejects(client.exec('UPDATE model_requests SET cached_input_quantity = 101 WHERE id = 1'),
      error => error.code === '23514');
    await assert.rejects(client.exec('UPDATE model_requests SET input_quantity = -1 WHERE id = 1'),
      error => error.code === '23514');
    await client.exec('DELETE FROM conversations WHERE id = 1');
    assert.equal((await client.query('SELECT count(*) AS count FROM model_requests')).rows[0].count, 0);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
