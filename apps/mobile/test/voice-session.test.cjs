const assert = require('node:assert/strict');
const { test } = require('node:test');
const { VoiceSession } = require('../src/voice-session.ts');
const { ChatLifecycle } = require('../src/chat-lifecycle.ts');

const flush = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  const sent = [], phases = [], errors = [], messages = [];
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: value => sent.push(value),
    close() { this.readyState = 3; },
    emit(value) { this.onmessage?.({ data: typeof value === 'object' && !(value instanceof ArrayBuffer) ? JSON.stringify(value) : value }); },
  };
  const audio = {
    prepare: async () => {}, record() { this.recorded = true; },
    finish: async () => new Uint8Array(130000),
    async play(bytes, callbacks) { this.played = bytes; this.callbacks = callbacks; },
    stop() { this.stopped = true; }, dispose() { this.disposed = true; },
  };
  const voice = new VoiceSession('http://192.168.1.2:3000', 1, audio, {
    phase: value => phases.push(value), error: value => errors.push(value),
    history: () => {}, message: value => messages.push(value), patch: () => {},
    discard: id => messages.splice(messages.findIndex(row => row.id === id), 1),
  }, url => { assert.equal(url, 'ws://192.168.1.2:3000/api/chat'); return socket; });
  const controls = () => sent.filter(value => typeof value === 'string').map(value => JSON.parse(value));
  return { socket, voice, audio, sent, controls, phases, errors, messages };
}

test('hold cancels early release, interrupts generation and ignores stale audio', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  await ready(h);
  const prepare = h.voice.startRecording(true);
  h.voice.releaseHold();
  await prepare;
  h.socket.emit({ type: 'audio.ready' }); await flush();
  assert.equal(h.audio.recorded, undefined);
  assert.equal(h.controls().at(-1).type, 'audio.cancel');
  h.socket.emit({ type: 'transcript', message: { id: 1 } });
  h.socket.emit({ type: 'assistant.start', message: { id: 2 } });
  await flush();
  await h.voice.startRecording(true);
  assert.deepEqual(h.controls().slice(-2).map(c => c.type), ['turn.interrupt', 'audio.start']);
  h.socket.emit(new ArrayBuffer(5));
  h.socket.emit({ type: 'turn.interrupted', messageId: 2, discarded: true });
  h.socket.emit({ type: 'audio.ready' }); await flush();
  assert.deepEqual(h.messages, [{ id: 1 }]);
  assert.equal(h.phases.at(-1), 'recording');
  h.voice.releaseHold();
  assert.equal(h.controls().at(-1).type, 'audio.cancel');
  assert.equal(h.phases.at(-1), 'ready');
});

async function ready(h) {
  h.socket.emit({ type: 'connected' });
  h.socket.emit({ type: 'session.ready', conversation: { id: 1 } });
  await flush(); await flush();
  assert.equal(h.phases.at(-1), 'ready');
}

test('uploads bounded binary frames and acknowledges actual playback, not receipt', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } });
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  await ready(h);
  assert.deepEqual(h.controls()[0], { type: 'session.start', characterId: 1 });
  await h.voice.startRecording();
  assert.equal(h.phases.at(-1), 'preparing');
  assert.deepEqual(h.controls().at(-1), { type: 'audio.start', mimeType: 'audio/mp4' });
  h.socket.emit({ type: 'audio.ready' }); await flush();
  assert.equal(h.audio.recorded, true);
  await h.voice.finishRecording();
  const binary = h.sent.filter(value => value instanceof ArrayBuffer);
  assert.equal(binary.length, 2);
  assert.equal(binary.reduce((size, part) => size + part.byteLength, 0), 130000);
  assert.ok(binary.every(part => part.byteLength <= 65536));
  assert.equal(h.controls().at(-1).type, 'audio.end');

  h.socket.emit({ type: 'audio.output.start', messageId: 2, mimeType: 'audio/mpeg', byteLength: 3 });
  h.socket.emit(new Uint8Array([1, 2, 3]).buffer);
  h.socket.emit({ type: 'audio.output.end', messageId: 2 });
  await flush();
  assert.deepEqual([...h.audio.played], [1, 2, 3]);
  assert.equal(h.controls().some(event => event.type.startsWith('playback.')), false);
  h.audio.callbacks.started();
  assert.equal(h.controls().at(-1).type, 'playback.started');
  h.audio.callbacks.completed();
  h.audio.callbacks.completed();
  assert.equal(h.controls().filter(event => event.type === 'playback.completed').length, 1);
  assert.equal(h.phases.at(-1), 'playing');
  h.socket.emit({ type: 'turn.completed', messageId: 2 }); await flush();
  assert.equal(h.phases.at(-1), 'ready');
});

test('incomplete reply audio closes the session instead of reporting successful playback', async t => {
  const h = harness(); t.after(() => h.voice.dispose());
  h.socket.emit({ type: 'audio.output.start', messageId: 2, mimeType: 'audio/mpeg', byteLength: 5 });
  h.socket.emit(new Uint8Array([1, 2]).buffer);
  h.socket.emit({ type: 'audio.output.end', messageId: 2 });
  await flush();
  assert.equal(h.socket.readyState, 3);
  assert.equal(h.audio.disposed, true);
  assert.match(h.errors.at(-1), /不完整/);
  assert.equal(h.audio.played, undefined);
});

test('leaving during microphone permission does not start a stale recording', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  await ready(h);
  let permission;
  h.audio.prepare = () => new Promise(resolve => { permission = resolve; });
  const preparing = h.voice.startRecording();
  h.voice.dispose();
  permission(); await preparing;
  assert.equal(h.controls().some(event => event.type === 'audio.start'), false);
  assert.equal(h.audio.disposed, true);
});

test('permission dialog keeps the connection and waits for the foreground before recording', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  const lifecycle = new ChatLifecycle('active', () => h.voice.dispose());
  t.after(() => lifecycle.dispose());
  await ready(h);
  let grant;
  h.audio.prepare = () => lifecycle.requestPermission(() => new Promise(resolve => { grant = resolve; }));
  const preparing = h.voice.startRecording();
  lifecycle.change('background');
  grant({ granted: true });
  await flush();
  assert.equal(h.socket.readyState, 1);
  assert.equal(h.controls().some(event => event.type === 'audio.start'), false);
  lifecycle.change('active');
  await preparing;
  assert.equal(h.controls().at(-1).type, 'audio.start');
  h.socket.emit({ type: 'audio.ready' }); await flush();
  assert.equal(h.audio.recorded, true);
  lifecycle.change('background');
  assert.equal(h.socket.readyState, 3);
  assert.equal(h.audio.disposed, true);
});

test('already granted permission bypasses the Android permission request on every recording', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  const lifecycle = new ChatLifecycle('active', () => h.voice.dispose());
  t.after(() => lifecycle.dispose());
  let queries = 0;
  const get = async () => { queries++; return { granted: true }; };
  const request = async () => { assert.fail('already granted permissions must not be requested again'); };
  h.audio.prepare = () => lifecycle.ensurePermission(get, request);
  await ready(h);
  await h.voice.startRecording();
  assert.equal(h.socket.readyState, 1);
  assert.equal(h.controls().at(-1).type, 'audio.start');
  h.socket.emit({ type: 'audio.ready' }); await flush();
  assert.equal(h.audio.recorded, true);
  await h.voice.finishRecording();
  h.socket.emit({ type: 'turn.completed', messageId: 2 }); await flush();
  await h.voice.startRecording();
  assert.equal(queries, 2);
  assert.equal(h.socket.readyState, 1);
  assert.equal(h.controls().filter(event => event.type === 'audio.start').length, 2);
});

test('permission revoked in settings is requested again with the lifecycle guard', async t => {
  let suspended = false;
  const lifecycle = new ChatLifecycle('active', () => { suspended = true; });
  t.after(() => lifecycle.dispose());
  let permission = { granted: true }, requests = 0;
  const get = async () => permission;
  const request = async () => {
    requests++;
    lifecycle.change('background');
    return { granted: true };
  };
  await lifecycle.ensurePermission(get, request);
  assert.equal(requests, 0);
  permission = { granted: false };
  const pending = lifecycle.ensurePermission(get, request);
  await flush();
  assert.equal(requests, 1);
  assert.equal(suspended, false);
  lifecycle.change('active');
  assert.equal((await pending).granted, true);
  lifecycle.change('background');
  assert.equal(suspended, true);
});

test('leaving while checking permission does not launch a permission request in the background', async () => {
  let suspended = false, queried;
  const lifecycle = new ChatLifecycle('active', () => { suspended = true; });
  const pending = lifecycle.ensurePermission(
    () => new Promise(resolve => { queried = resolve; }),
    async () => { assert.fail('the chat has already been suspended'); },
  );
  lifecycle.change('background');
  queried({ granted: false });
  await pending;
  assert.equal(suspended, true);
});

test('denied permission leaves the connection usable for another attempt', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  const lifecycle = new ChatLifecycle('active', () => h.voice.dispose());
  t.after(() => lifecycle.dispose());
  await ready(h);
  let deny;
  h.audio.prepare = async () => {
    await lifecycle.requestPermission(() => new Promise((_, reject) => { deny = reject; }));
  };
  const preparing = h.voice.startRecording();
  lifecycle.change('background');
  deny(new Error('麦克风权限未授权'));
  lifecycle.change('active');
  await preparing;
  assert.equal(h.phases.at(-1), 'ready');
  assert.equal(h.socket.readyState, 1);
  assert.match(h.errors.at(-1), /未授权/);
  assert.equal(h.controls().some(event => event.type === 'audio.start'), false);
  lifecycle.change('background');
  assert.equal(h.socket.readyState, 3);
});

test('leaving the chat while waiting for foreground cancels the recording attempt', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  const lifecycle = new ChatLifecycle('active', () => h.voice.dispose());
  t.after(() => lifecycle.dispose());
  await ready(h);
  h.audio.prepare = () => lifecycle.requestPermission(async () => {
    lifecycle.change('background');
    return { granted: true };
  });
  const preparing = h.voice.startRecording();
  await flush();
  h.voice.dispose(); lifecycle.dispose();
  await preparing;
  assert.equal(h.controls().some(event => event.type === 'audio.start'), false);
  assert.equal(h.audio.disposed, true);
});

test('playback failure is acknowledged once and a later completion is ignored', async t => {
  const h = harness(); t.after(() => h.voice.dispose());
  h.socket.emit({ type: 'audio.output.start', messageId: 2, mimeType: 'audio/mpeg', byteLength: 1 });
  h.socket.emit(new Uint8Array([1]).buffer);
  h.socket.emit({ type: 'audio.output.end', messageId: 2 });
  await flush();
  h.audio.callbacks.failed('播放失败');
  h.audio.callbacks.completed();
  assert.deepEqual(h.controls().filter(event => event.type.startsWith('playback.')),
    [{ type: 'playback.failed', messageId: 2 }]);
});

test('stopping speech reports completion once and allows the next recording', async t => {
  const previous = global.fetch;
  global.fetch = async () => new Response('[]');
  t.after(() => { global.fetch = previous; });
  const h = harness(); t.after(() => h.voice.dispose());
  await ready(h);
  h.socket.emit({ type: 'audio.output.start', messageId: 2, mimeType: 'audio/mpeg', byteLength: 1 });
  h.socket.emit(new Uint8Array([1]).buffer);
  h.socket.emit({ type: 'audio.output.end', messageId: 2 });
  await flush();
  h.audio.callbacks.started();
  h.voice.stopPlayback();
  h.voice.stopPlayback();
  h.audio.callbacks.failed('late player error');
  h.audio.callbacks.completed();
  assert.equal(h.audio.stopped, true);
  assert.equal(h.socket.readyState, 1);
  assert.deepEqual(h.controls().filter(event => event.type.startsWith('playback.')), [
    { type: 'playback.started', messageId: 2 },
    { type: 'playback.completed', messageId: 2 },
  ]);
  h.socket.emit({ type: 'turn.completed', messageId: 2 }); await flush();
  assert.equal(h.phases.at(-1), 'ready');
  await h.voice.startRecording();
  assert.equal(h.controls().at(-1).type, 'audio.start');
});
