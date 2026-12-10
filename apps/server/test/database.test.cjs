require('reflect-metadata');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { NestFactory } = require('@nestjs/core');
const { sql } = require('drizzle-orm');
const { integer, pgTable, text } = require('drizzle-orm/pg-core');
const { DATABASE_DIRECTORY } = require('../dist/database/database-directory');
const { DatabaseModule } = require('../dist/database/database.module');
const { DatabaseService } = require('../dist/database/database.service');

test('migrates on startup, supports vectors, and persists data across restarts', {
  timeout: 30000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'relac-database-'));
  let app;
  const records = pgTable('persistence_probe', {
    id: integer('id').primaryKey(),
    value: text('value').notNull(),
  });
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

    await db.execute(sql`
      CREATE TABLE persistence_probe (id integer PRIMARY KEY, value text NOT NULL)
    `);
    await db.insert(records).values({ id: 1, value: 'Hello, RELAC!' });
    await app.close();
    app = undefined;

    app = await open();
    db = app.get(DatabaseService).db;
    assert.deepEqual(await db.select().from(records), [
      { id: 1, value: 'Hello, RELAC!' },
    ]);

    const migrations = await db.execute(sql`
      SELECT count(*)::integer AS count FROM drizzle.__drizzle_migrations
    `);
    assert.equal(migrations.rows[0].count, 1);
  } finally {
    if (app) await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
