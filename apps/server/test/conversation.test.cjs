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
const { ConversationGateway, buildSystemPrompt } = require('../dist/conversation/conversation.gateway');
const { SpeechProviderService } = require('../dist/conversation/speech-provider.service');
const { parseAssessment } = require('../dist/conversation/assessment.service');
const coachPrompt = require('../src/config/prompts/assessment.json');
const { randomUUID } = require('node:crypto');

test('context budget keeps the current utterance and removes whole old turns', () => {
  const { fitContext } = require('../dist/conversation/context-window');
  const turns = [
    { role: 'user', content: '问'.repeat(2000) },
    { role: 'assistant', content: 'old' },
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi' },
    { role: 'user', content: 'now' },
  ];
  assert.deepEqual(fitContext('system', turns, 4096), turns.slice(2));
  assert.deepEqual(fitContext('system', turns, 8192), turns);
  assert.deepEqual(JSON.parse(fitContext('system', turns, 4096, true)[0].content),
    { history: turns.slice(2, 4), utterance: 'now' });
  assert.throws(() => fitContext('长'.repeat(2000), turns, 4096), /上下文窗口不足/);
});

test('summary prompt and output budget scale with the model window', () => {
  const { summarySystem } = require('../dist/conversation/rolling-summary');
  const { summaryBudget } = require('../dist/conversation/context-window');
  for (const [size, target, limit] of [[8192, 410, 819], [32768, 1638, 3276], [131072, 6554, 13107]]) {
    assert.deepEqual(summaryBudget(size), { target, limit });
    const prompt = summarySystem(size);
    assert.ok(prompt.includes(target + ' Tokens') && prompt.includes(limit + ' Tokens'));
    assert.doesNotMatch(prompt, /英文|250 个|\{target\}|\{limit\}/);
  }
  assert.equal(summarySystem(), summarySystem(32768));
});

test('summary thresholds follow token usage, keep whole turns and bound each batch', () => {
  const { summaryBatch, summarySystem, withSummary } = require('../dist/conversation/rolling-summary');
  const { estimate, inputBudget, fitContext } = require('../dist/conversation/context-window');
  const rows = Array.from({ length: 101 }, (_, i) => ({
    position: i + 1, role: i % 2 ? 'assistant' : 'user', content: 'ok',
  }));
  assert.equal(summaryBatch('system', null, rows, 8192), undefined);
  assert.equal(fitContext('system', rows, 8192).length, 101);
  const long = rows.map(row => ({ ...row, content: 'x'.repeat(300) }));
  const first = summaryBatch('system', null, long, 8192);
  assert.ok(first.through < 100 && first.through % 2 === 0);
  assert.ok(estimate(summarySystem(8192)) + estimate(first.content) <= inputBudget(8192, 819));
  const rest = long.slice(first.through);
  const next = summaryBatch('system', 'earlier', rest, 8192);
  assert.equal(JSON.parse(next.content).previous, 'earlier');
  assert.equal(JSON.parse(next.content).messages.length, next.through - first.through);
  assert.ok(next.through < 101);
  assert.equal(summaryBatch('system', 'latest', long.slice(next.through), 8192), undefined);
  const medium = rows.map(row => ({ ...row, content: 'x'.repeat(140) }));
  const batch = summaryBatch('system', null, medium, 8192);
  const cost = medium.slice(batch.through).reduce((sum, r) => sum + estimate(r.content), 2048 + 819 + estimate('system'));
  assert.ok(cost <= 4096 && cost > 3700);
  assert.equal(withSummary('base', '古'.repeat(3000), 'now', 4096), 'base');
});

test('injects only the selected CEFR profile between persona and constraints', () => {
  const levels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
  const { difficulty } = require('../src/config/prompts/conversation.json');
  const common = [...difficulty.instructions, ...difficulty.support, ...difficulty.persona, ...difficulty.check];
  const unrestricted = buildSystemPrompt('Ada', null);
  assert.ok(!unrestricted.includes(difficulty.title));
  for (const rule of common) assert.ok(!unrestricted.includes(rule));
  for (const level of levels) {
    const parts = buildSystemPrompt('Ada', level).split('\n\n');
    assert.equal(parts.length, 4);
    assert.equal(parts[1], '# 角色人设\nAda');
    assert.deepEqual(parts[2].split('\n').slice(0, 2), [
      '# 英语对话难度',
      '当前对话的目标语言等级为 CEFR ' + level + '（' + difficulty.names[level] + '）。',
    ]);
    assert.doesNotMatch(parts[2], /EVP|EGP|English (Vocabulary|Grammar) Profile|British Council|EAQUALS|Core Inventory/i);
    if (level === 'A2') {
      assert.match(parts[2], /CEFR A2（Elementary）/);
      assert.match(parts[2], /I’ll pick you up at six/);
      assert.match(parts[2], /Wait, did you forget already/);
    }
    assert.ok(parts[3].startsWith('# 约束'));
    for (const rule of common) assert.equal(parts[2].split(rule).length, 2);
    assert.equal(parts[2].includes('5～15'), level === 'A2');
    const profile = require('../src/config/prompts/difficulty/' + level.toLowerCase() + '.json');
    for (const key of ['positioning', 'vocabulary', 'grammar', 'structure', 'interaction', 'examples']) {
      assert.ok(profile[key]?.length, level + ' missing ' + key);
    }
    assert.deepEqual(parts[2].split('\n').slice(2), [
      ...difficulty.instructions, ...Object.values(profile).flat(),
      ...difficulty.support, ...difficulty.persona, ...difficulty.check,
    ]);
  }
});

test('accepts empty assessments and rejects fabricated excerpts and mismatched categories', () => {
  for (const { utterance, output } of coachPrompt.examples)
    assert.deepEqual(parseAssessment(JSON.stringify(output), utterance), output.issues);
  const { utterance, output } = coachPrompt.examples[0];
  assert.throws(() => parseAssessment(JSON.stringify(output), 'Different sentence.'));
  assert.throws(() => parseAssessment(JSON.stringify({ issues: [
    { ...output.issues[0], category: 'collocation' },
  ] }), utterance));
});

test('REST configuration and characters, reusable conversations, voice turns and failure recovery', {
  timeout: 45000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'relac-chat-'));
  const requests = [];
  const evaluations = [];
  const gate = Promise.withResolvers();
  const summaryGate = Promise.withResolvers();
  const summaries = [];
  const { summarySystem } = require('../dist/conversation/rolling-summary');
  let failTts = false;
  let llmMode = 'normal';
  let limitedCalls = 0;
  const waiting = Promise.withResolvers();
  let coachCalls = 0;
  let failAsr = false;
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url === '/v1/chat/completions' && JSON.parse(body).messages[0].content === summarySystem(8192)) {
      const number = summaries.push(JSON.parse(JSON.parse(body).messages[1].content));
      if (number === 1) await summaryGate.promise;
      res.setHeader('Content-Type', 'text/event-stream');
      const choice = { index: 0, delta: { content: 'memory-' + number }, finish_reason: number === 2 ? 'length' : 'stop' };
      res.end(`data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (req.url === '/v1/chat/completions' && JSON.parse(body).messages[0].content.includes('"categories"')) {
      if (++coachCalls === 1) {
        res.writeHead(429, { 'Retry-After': '0.02', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Busy' } }));
        return;
      }
      const number = evaluations.push(JSON.parse(body));
      if (number === 1) await gate.promise;
      const content = number === 2 ? '{"issues":"invalid"}' : '{"issues":[]}';
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    requests.push({ path: req.url, body, headers: req.headers });
    if (req.url === '/v1/audio/transcriptions') {
      res.statusCode = failAsr ? 503 : 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(failAsr ? { error: 'ASR unavailable' }
        : { text: 'How are you?', usage: { type: 'duration', seconds: 2.75 } }));
    } else if (req.url === '/v1/chat/completions') {
      if (llmMode === 'http-error' || llmMode === 'cancel-retry') {
        limitedCalls++;
        if (llmMode === 'cancel-retry') waiting.resolve();
        else res.setHeader('Retry-After', '0.02');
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
    const readCalls = async () => (await db.select().from(modelRequests).orderBy(modelRequests.id))
      .filter(row => row.request.purpose !== 'assessment');
    const readLlm = async () => (await readCalls()).filter(row => row.kind === 'llm');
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
    assert.equal((await api('/settings/llm')).body.contextWindow, 32768);
    for (const contextWindow of [2048, 4096.5, '8192']) {
      assert.equal((await api('/settings/llm', 'PUT', { ...config, contextWindow })).status, 400);
    }
    assert.equal((await api('/settings/asr', 'PUT', { ...config, contextWindow: 8192 })).status, 400);
    const { apiKey, ...withoutKey } = { ...config, contextWindow: 16384 };
    await api('/settings/llm', 'PUT', withoutKey);
    assert.equal((await api('/settings/llm')).body.contextWindow, 16384);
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
    assert.equal(history[0].assessment.status, 'pending');
    gate.resolve();
    assert.deepEqual((await client.wait('assessment')).assessment, { status: 'completed', issues: [] });
    assert.deepEqual(JSON.parse(evaluations[0].messages.at(-1).content), { history: [], utterance: 'How are you?' });
    assert.ok(!evaluations[0].messages[0].content.includes('You are Ada.'));
    const assessmentCall = (await db.select().from(modelRequests)).find(row => row.request.purpose === 'assessment');
    assert.equal(assessmentCall.messageId, history[0].id);
    assert.equal(assessmentCall.status, 'completed');
    assert.equal(coachCalls, 2);
    assert.equal(assessmentCall.request.maxRetries, 2);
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
    const initialRecords = await readCalls();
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

    assert.equal(character.difficulty, null);
    const changeLevel = difficulty => api(`/characters/${character.id}`, 'PATCH', { difficulty });
    assert.equal((await changeLevel('B3')).status, 400);
    assert.equal((await changeLevel('B1')).body.difficulty, 'B1');
    failTts = true;
    second.send({ type: 'audio.start', mimeType: 'audio/webm' });
    await second.wait('audio.ready');
    second.ws.send(Buffer.from('next-audio'));
    second.send({ type: 'audio.end' });
    assert.equal((await second.wait('error')).message, 'Speech synthesis service failed');
    assert.equal((await client.wait('assessment')).assessment.status, 'error');
    assert.equal(JSON.parse(evaluations[1].messages.at(-1).content).history.at(-1).content, 'I am well!');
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
    const ttsFailure = (await readCalls()).at(-1);
    assert.equal(ttsFailure.kind, 'tts');
    assert.equal(ttsFailure.status, 'error');
    assert.equal(ttsFailure.error.cause.cause.statusCode, 502);
    const llmRequest = JSON.parse(requests.filter(req => req.path === '/v1/chat/completions').at(-1).body);
    assert.equal(llmRequest.messages[0].content, buildSystemPrompt(character.systemPrompt, 'B1'));
    assert.equal((await changeLevel(null)).body.difficulty, null);
    assert.ok(!JSON.stringify(llmRequest).includes('issues'));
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
        assert.equal(limitedCalls, 3);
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
    llmMode = 'cancel-retry';
    interrupt.send({ type: 'audio.start', mimeType: 'audio/webm' });
    await interrupt.wait('audio.ready');
    interrupt.ws.send(Buffer.from('interrupt-retry'));
    interrupt.send({ type: 'audio.end' });
    await waiting.promise;
    await new Promise(resolve => setTimeout(resolve, 100));
    interrupt.send({ type: 'turn.interrupt' });
    assert.equal((await interrupt.wait('turn.interrupted')).discarded, true);
    assert.equal(limitedCalls, 4);
    const countBeforeAsrFailure = (await readCalls()).length;
    failAsr = true;
    second.send({ type: 'audio.start', mimeType: 'audio/webm' });
    await second.wait('audio.ready');
    second.ws.send(Buffer.from('next-audio'));
    second.send({ type: 'audio.end' });
    await second.wait('error');
    assert.equal(errors.at(-1).stage, 'asr');
    assert.equal(errors.at(-1).error.cause.cause.statusCode, 503);
    const afterAsrFailure = await readCalls();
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
    // A slow summary must not hold the voice session lock or duplicate work.
    failAsr = false;
    llmMode = 'normal';
    await api('/settings/llm', 'PUT', { ...config, contextWindow: 8192 });
    const { ConversationService } = require('../dist/conversation/conversation.service');
    const chat = app.get(ConversationService);
    const gateway = app.get(ConversationGateway);
    const seed = async marker => {
      const turn = await chat.beginTurn(conversation.id, marker + 'x'.repeat(14400));
      await chat.updateMessage(turn.assistant.id, { content: 'ok', generationStatus: 'completed', playbackStatus: 'completed' });
      return turn;
    };
    const voice = connect();
    await voice.wait('connected');
    voice.send({ type: 'session.start', characterId: character.id });
    await voice.wait('session.ready');
    const talk = async () => {
      voice.send({ type: 'audio.start', mimeType: 'audio/webm' });
      await voice.wait('audio.ready');
      voice.ws.send(Buffer.from('audio'));
      voice.send({ type: 'audio.end' });
      const answer = await voice.wait('assistant.completed');
      await voice.wait('audio.output.end');
      voice.send({ type: 'playback.completed', messageId: answer.messageId });
      await voice.wait('turn.completed');
    };
    const first = await seed('first detail');
    await talk();
    await talk();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].previous, null);
    assert.equal((await chat.conversation(conversation.id)).summary, null);
    summaryGate.resolve();
    await Promise.all([...gateway.cleanup]);
    const saved = await chat.conversation(conversation.id);
    assert.equal(saved.summary, 'memory-1');
    assert.equal(saved.summarizedThrough, first.assistant.position);
    assert.equal(await chat.saveSummary(saved.id, 0, 1, 'stale'), false);
    const next = await seed('second detail');
    await talk();
    await Promise.all([...gateway.cleanup]);
    const failed = await chat.conversation(saved.id);
    assert.equal(failed.summary, saved.summary);
    assert.equal(failed.summarizedThrough, saved.summarizedThrough);
    const records = await readLlm();
    const last = records.filter(r => r.request.purpose === 'conversation').at(-1).request;
    assert.match(last.system, /memory-1/);
    assert.ok(!JSON.stringify(last.messages).includes('first detail'));
    assert.equal(records.filter(r => r.request.purpose === 'summary').at(-1).request.maxOutputTokens, 819);
    await talk();
    await Promise.all([...gateway.cleanup]);
    assert.equal(summaries[2].previous, 'memory-1');
    assert.ok(!JSON.stringify(summaries[2]).includes('first detail'));
    assert.ok(JSON.stringify(summaries[2]).includes('second detail'));
    const updated = await chat.conversation(saved.id);
    assert.equal(updated.summary, 'memory-3');
    assert.equal(updated.summarizedThrough, next.assistant.position);
    assert.ok((await chat.history(saved.id, undefined, 100)).some(m => m.id === first.user.id));
    assert.equal((await api(`/conversations/${conversation.id}`, 'DELETE')).status, 200);
    assert.deepEqual(await db.select().from(modelRequests), []);
    assert.equal((await api(`/characters/${character.id}`, 'DELETE')).status, 200);
  } finally {
    gate.resolve();
    summaryGate.resolve();
    for (const socket of sockets) socket.terminate();
    if (app) await app.close();
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
