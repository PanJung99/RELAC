require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Test } = require('@nestjs/testing');
const { WsAdapter } = require('@nestjs/platform-ws');
const { WebSocket } = require('ws');
const { AppModule } = require('../dist/app.module');
const { DATABASE_DIRECTORY } = require('../dist/database/database-directory');
const { DatabaseService } = require('../dist/database/database.service');
const { modelRequests } = require('../dist/database/schema');
const { eq } = require('drizzle-orm');
const { ConversationGateway } = require('../dist/conversation/conversation.gateway');
const { SpeechProviderService } = require('../dist/conversation/speech-provider.service');
const { randomUUID } = require('node:crypto');

test('REST configuration and characters, reusable conversations, voice turns and failure recovery', {
  timeout: 45000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'relac-chat-'));
  const requests = [];
  let failTts = false;
  let llmMode = 'normal';
  let failAsr = false;
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests.push({ path: req.url, body, headers: req.headers });
    if (req.url === '/v1/audio/transcriptions') {
      res.statusCode = failAsr ? 503 : 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(failAsr ? { error: 'ASR unavailable' }
        : { text: 'How are you?', usage: { type: 'duration', seconds: 2.75 } }));
    } else if (req.url === '/v1/chat/completions') {
      if (llmMode === 'http-error') {
        res.statusCode = 429;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'Rate limited secret', type: 'rate_limit' } }));
        return;
      }
      res.setHeader('Content-Type', 'text/event-stream');
      const chunk = (delta, finish_reason = null) => ({ id: 'test', object: 'chat.completion.chunk',
        created: 1, model: 'test-model', choices: [{ index: 0, delta, finish_reason }] });
      if (llmMode !== 'empty') res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'I am well!' }))}\n\n`);
      if (llmMode === 'hold-llm') return;
      if (llmMode === 'broken') {
        await new Promise(resolve => setTimeout(resolve, 50));
        res.destroy();
        return;
      }
      if (llmMode === 'delayed') {
        await new Promise(resolve => setTimeout(resolve, 50));
        res.write(`data: ${JSON.stringify(chunk({ content: ' How about you?' }))}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ ...chunk({}, llmMode === 'empty' ? 'length' : 'stop'),
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30,
          prompt_tokens_details: { cached_tokens: 5 },
          completion_tokens_details: { reasoning_tokens: 4 } } })}\n\n`);
      res.end('data: [DONE]\n\n');
    } else if (req.url === '/v1/audio/speech') {
      if (llmMode === 'hold-tts') return;
      res.statusCode = failTts ? 502 : 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.end(failTts ? 'failure' : Buffer.from('test-mp3'));
    } else { res.statusCode = 404; res.end(); }
  });
  let app;
  const sockets = [];
  try {
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_DIRECTORY).useValue(directory).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    app.useWebSocketAdapter(new WsAdapter(app));
    await app.listen(0, '127.0.0.1');
    const errors = [];
    app.get(ConversationGateway).logger.error = entry => errors.push(entry);
    const db = app.get(DatabaseService).db;
    const readLlm = () => db.select().from(modelRequests).where(eq(modelRequests.kind, 'llm')).orderBy(modelRequests.id);
    const address = await app.getUrl();
    async function api(path, method = 'GET', body) {
      const response = await fetch(`${address}/api${path}`, {
        method, headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    }
    assert.equal((await api('/settings')).body.llm, null);
    const config = { baseURL: `http://127.0.0.1:${provider.address().port}/v1`, model: 'test-model', apiKey: 'secret' };
    for (const key of ['asr', 'llm', 'tts']) {
      const saved = await api(`/settings/${key}`, 'PUT', { ...config, ...(key === 'tts' ? { voice: 'test' } : {}) });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.hasApiKey, true);
      assert.equal(saved.body.apiKey, undefined);
    }
    const { apiKey, ...withoutKey } = config;
    await api('/settings/llm', 'PUT', withoutKey);
    assert.equal((await api('/settings/llm')).body.hasApiKey, true);
    assert.equal((await api('/settings/tts', 'PUT', config)).status, 400);
    assert.equal((await api('/settings/unknown')).status, 400);
    assert.equal((await api('/characters', 'POST', { name: '' })).status, 400);
    const character = (await api('/characters', 'POST', { name: 'Ada', systemPrompt: 'You are Ada.' })).body;
    const conversation = (await api(`/characters/${character.id}/conversation`, 'POST')).body;
    const resumed = (await api(`/characters/${character.id}/conversation`, 'POST')).body;
    assert.equal(resumed.id, conversation.id);
    assert.equal((await api(`/characters/${character.id}`, 'DELETE')).status, 409);

    function connect() {
      const ws = new WebSocket(`${address.replace('http', 'ws')}/api/chat`);
      sockets.push(ws);
      const events = [];
      const audio = [];
      ws.on('message', (data, binary) => binary ? audio.push(data) : events.push(JSON.parse(data.toString())));
      const wait = async (type) => {
        const until = Date.now() + 10000;
        while (Date.now() < until) {
          const index = events.findIndex(event => event.type === type);
          if (index >= 0) return events.splice(index, 1)[0];
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Missing event ${type}: ${JSON.stringify(events)}`);
      };
      return { ws, wait, audio, send: (event) => ws.send(JSON.stringify(event)) };
    }
    const client = connect();
    await client.wait('connected');
    client.ws.send('invalid json');
    assert.equal((await client.wait('error')).message, 'Invalid JSON');
    client.send({ type: 'session.start', characterId: character.id });
    assert.equal((await client.wait('session.ready')).conversation.id, conversation.id);
    client.send({ type: 'audio.start', mimeType: 'audio/webm;codecs=opus' });
    await client.wait('audio.ready');

    const second = connect();
    await second.wait('connected');
    second.send({ type: 'session.start', characterId: character.id });
    await second.wait('session.ready');
    second.send({ type: 'audio.start', mimeType: 'audio/webm' });
    assert.equal((await second.wait('error')).message, 'Conversation is busy');
    assert.equal((await api(`/conversations/${conversation.id}`, 'DELETE')).status, 409);

    client.ws.send(Buffer.from('recorded-audio'));
    client.send({ type: 'audio.end' });
    assert.equal((await client.wait('transcript')).message.content, 'How are you?');
    const reply = await client.wait('assistant.completed');
    assert.equal(reply.content, 'I am well!');
    await client.wait('audio.output.end');
    assert.equal(Buffer.concat(client.audio).toString(), 'test-mp3');
    let history = (await api(`/conversations/${conversation.id}/messages`)).body;
    assert.equal(history[1].playbackStatus, 'not_started');
    client.send({ type: 'playback.started', messageId: reply.messageId });
    client.send({ type: 'playback.completed', messageId: reply.messageId });
    await client.wait('turn.completed');
    history = (await api(`/conversations/${conversation.id}/messages`)).body;
    assert.equal(history[1].playbackStatus, 'completed');
    let audits = await readLlm();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].messageId, reply.messageId);
    assert.equal(audits[0].conversationId, conversation.id);
    assert.equal(audits[0].status, 'completed');
    const system = audits[0].request.system;
    const { basePersona, constraints } = require('../src/config/prompts/conversation.json');
    const [base, persona, rules] = system.split('\n\n');
    assert.deepEqual(base.split('\n'), ['# 基础人设', ...basePersona.instructions]);
    assert.equal(persona, '# 角色人设\nYou are Ada.');
    assert.ok(rules.startsWith('# 约束\n'));
    for (const group of [constraints.replyLength, constraints.outputFormat, constraints.conversationBehavior]) {
      for (const rule of group) assert.equal(rules.split(rule).length, 2);
    }
    assert.equal(audits[0].response, 'I am well!');
    assert.equal(audits[0].finishReason, 'stop');
    assert.equal(audits[0].inputQuantity, 20);
    assert.equal(audits[0].inputUnit, 'token');
    assert.equal(audits[0].outputQuantity, 10);
    assert.equal(audits[0].outputUnit, 'token');
    assert.equal(audits[0].cachedInputQuantity, 5);
    assert.equal(audits[0].rawUsage.outputTokenDetails.reasoningTokens, 4);
    assert.ok(audits[0].firstChunkAt >= audits[0].createdAt);
    assert.ok(audits[0].completedAt >= audits[0].firstChunkAt);
    assert.ok(audits[0].durationMs >= 0);
    assert.equal(JSON.stringify(audits).includes('secret'), false);
    assert.equal(errors.length, 0);
    const initialRecords = await db.select().from(modelRequests).orderBy(modelRequests.id);
    assert.deepEqual(initialRecords.map(row => row.kind), ['asr', 'llm', 'tts']);
    assert.equal(new Set(initialRecords.map(row => row.requestId)).size, 1);
    assert.equal(initialRecords[0].messageId, history[0].id);
    assert.equal(initialRecords[0].inputQuantity, 2.75);
    assert.equal(initialRecords[0].inputUnit, 'second');
    assert.equal(initialRecords[0].outputQuantity, null);
    assert.equal(initialRecords[0].response.text, 'How are you?');
    assert.equal(initialRecords[2].messageId, reply.messageId);
    assert.equal(initialRecords[2].inputQuantity, 10);
    assert.equal(initialRecords[2].inputUnit, 'character');
    assert.equal(initialRecords[2].outputQuantity, null);
    assert.equal(initialRecords[2].outputUnit, null);
    assert.deepEqual(initialRecords[2].response, { mimeType: 'audio/mpeg', byteLength: 8 });

    failTts = true;
    second.send({ type: 'audio.start', mimeType: 'audio/webm' });
    await second.wait('audio.ready');
    second.ws.send(Buffer.from('next-audio'));
    second.send({ type: 'audio.end' });
    assert.equal((await second.wait('error')).message, 'Speech synthesis service failed');
    history = (await api(`/conversations/${conversation.id}/messages`)).body;
    assert.equal(history.length, 4);
    assert.equal(history[3].generationStatus, 'completed');
    assert.equal(history[3].playbackStatus, 'failed');
    assert.equal(errors.at(-1).stage, 'tts');
    assert.equal(errors.at(-1).error.cause.cause.statusCode, 502);
    assert.equal(errors.at(-1).error.cause.cause.responseBody, 'failure');
    audits = await readLlm();
    assert.equal(audits[1].status, 'completed');
    assert.equal(audits[1].requestId, errors.at(-1).requestId);
    const ttsFailure = (await db.select().from(modelRequests).orderBy(modelRequests.id)).at(-1);
    assert.equal(ttsFailure.kind, 'tts');
    assert.equal(ttsFailure.status, 'error');
    assert.equal(ttsFailure.error.cause.cause.statusCode, 502);
    const llmRequest = JSON.parse(requests.filter(req => req.path === '/v1/chat/completions').at(-1).body);
    assert.equal(llmRequest.messages[0].content, system);
    assert.ok(llmRequest.messages.some(message => message.content === 'I am well!'));
    assert.equal(requests.find(req => req.path === '/v1/chat/completions').headers.authorization, 'Bearer secret');
    assert.ok(requests.find(req => req.path === '/v1/audio/transcriptions').body.includes('recorded-audio'));
    assert.equal((await api(`/conversations/${conversation.id}/messages?before=3&limit=1`)).body[0].position, 2);

    for (const mode of ['empty', 'http-error', 'broken']) {
      llmMode = mode;
      second.send({ type: 'audio.start', mimeType: 'audio/webm' });
      await second.wait('audio.ready');
      second.ws.send(Buffer.from('next-audio'));
      second.send({ type: 'audio.end' });
      await second.wait('error');
      audits = await readLlm();
      const audit = audits.at(-1);
      assert.equal(audit.status, 'error');
      assert.equal(audit.response, mode === 'broken' ? 'I am well!' : '');
      if (mode === 'broken') assert.ok(audit.firstChunkAt);
      else assert.equal(audit.firstChunkAt, null);
      assert.equal(errors.at(-1).stage, 'llm');
      assert.equal(errors.at(-1).requestId, audit.requestId);
      if (mode === 'empty') {
        assert.equal(audit.finishReason, 'length');
        assert.equal(audit.rawUsage.outputTokenDetails.reasoningTokens, 4);
        assert.match(audit.error.message, /empty text/);
      } else if (mode === 'http-error') {
        assert.equal(audit.error.statusCode, 429);
        assert.match(audit.error.responseBody, /Rate limited/);
      } else {
        assert.ok(audit.error.message);
      }
    }
    assert.equal(JSON.stringify(errors).includes('secret'), false);
    assert.equal(JSON.stringify(audits).includes('secret'), false);

    failTts = false;
    const interrupt = connect();
    await interrupt.wait('connected');
    interrupt.send({ type: 'session.start', characterId: character.id });
    await interrupt.wait('session.ready');
    const priorErrors = errors.length;
    for (const mode of ['hold-llm', 'hold-tts', 'playback']) {
      llmMode = mode;
      interrupt.send({ type: 'audio.start', mimeType: 'audio/webm' });
      await interrupt.wait('audio.ready');
      interrupt.ws.send(Buffer.from('interrupt-audio'));
      interrupt.send({ type: 'audio.end' });
      const draft = (await interrupt.wait('assistant.start')).message;
      await interrupt.wait('assistant.delta');
      if (mode !== 'hold-llm') await interrupt.wait('assistant.completed');
      if (mode === 'playback') await interrupt.wait('audio.output.end');
      interrupt.send({ type: 'turn.interrupt' });
      interrupt.send({ type: 'audio.start', mimeType: 'audio/webm' });
      const ack = await interrupt.wait('turn.interrupted');
      assert.equal(ack.messageId, draft.id);
      assert.equal(ack.discarded, mode === 'hold-llm');
      await interrupt.wait('audio.ready');
      interrupt.ws.send(Buffer.from('cancelled'));
      interrupt.send({ type: 'audio.cancel' });
      const rows = (await api(`/conversations/${conversation.id}/messages`)).body;
      const saved = rows.find(row => row.id === draft.id);
      if (mode === 'hold-llm') assert.equal(saved, undefined);
      else assert.equal(saved.playbackStatus, 'completed');
    }
    assert.equal(errors.length, priorErrors);
    const countBeforeAsrFailure = (await db.select().from(modelRequests)).length;
    failAsr = true;
    second.send({ type: 'audio.start', mimeType: 'audio/webm' });
    await second.wait('audio.ready');
    second.ws.send(Buffer.from('next-audio'));
    second.send({ type: 'audio.end' });
    await second.wait('error');
    assert.equal(errors.at(-1).stage, 'asr');
    assert.equal(errors.at(-1).error.cause.cause.statusCode, 503);
    const afterAsrFailure = await db.select().from(modelRequests).orderBy(modelRequests.id);
    assert.equal(afterAsrFailure.length, countBeforeAsrFailure + 1);
    assert.equal(afterAsrFailure.at(-1).kind, 'asr');
    assert.equal(afterAsrFailure.at(-1).status, 'error');
    assert.equal(afterAsrFailure.at(-1).messageId, null);
    assert.equal(afterAsrFailure.at(-1).conversationId, conversation.id);
    assert.equal(afterAsrFailure.at(-1).inputQuantity, null);

    // 消费者停止接收文字后，独立审计分支仍应保存完整模型结果。
    llmMode = 'delayed';
    const iterator = app.get(SpeechProviderService).reply(config, 'You are Ada.',
      [{ role: 'user', content: 'Hello' }], new AbortController().signal,
      { requestId: randomUUID(), conversationId: conversation.id, messageId: audits.at(-1).messageId });
    assert.equal((await iterator.next()).value, 'I am well!');
    await iterator.return();
    audits = await readLlm();
    assert.equal(audits.at(-1).status, 'completed');
    assert.equal(audits.at(-1).response, 'I am well! How about you?');
    assert.equal((await api(`/conversations/${conversation.id}`, 'DELETE')).status, 200);
    assert.deepEqual(await db.select().from(modelRequests), []);
    assert.equal((await api(`/characters/${character.id}`, 'DELETE')).status, 200);
  } finally {
    for (const socket of sockets) socket.terminate();
    if (app) await app.close();
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
