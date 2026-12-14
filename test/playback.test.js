import test from 'node:test';
import assert from 'node:assert/strict';
import { engine } from '../www/js/audio/engine.js';
import { SOURCES } from '../www/js/directory.js';

globalThis.window = {};
globalThis.location = { protocol: 'https:' };
const station = (name) => ({ name, url: 'https://radio.example/' + name });

class TestAudio extends EventTarget {
  static instances = [];
  constructor() {
    super();
    TestAudio.instances.push(this);
  }
  async play() {
    if (!this.src.endsWith('/slow')) this.dispatchEvent(new Event('playing'));
  }
  removeAttribute() { this.src = ''; }
  load() {}
  pause() {}
}
globalThis.Audio = TestAudio;
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a new station supersedes a pending connection and releases the old audio', async (t) => {
  t.after(() => engine.stop());
  const first = engine.play(station('slow'));
  await tick();
  const old = TestAudio.instances.at(-1);
  assert.equal(old.src, station('slow').url);
  await engine.play(station('fast'));
  assert.equal(engine.state, 'playing');
  await first;
  assert.equal(old.src, '');
  assert.equal(engine.sourceUrl, station('fast').url);
});

test('cancel tuning stops the stream without another connection attempt', async () => {
  const pending = engine.play(station('slow'));
  await tick();
  const count = TestAudio.instances.length;
  engine.toggle();
  await pending;
  assert.equal(engine.state, 'stopped');
  assert.equal(TestAudio.instances.length, count);
  assert.equal(TestAudio.instances.at(-1).src, '');
});

test('a late playlist cannot replace the new stream address', async (t) => {
  t.after(() => engine.stop());
  const response = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => response.promise);
  const pending = engine.play(station('old.pls'));
  await tick();
  await engine.play(station('new'));
  response.resolve(new Response('File1=https://radio.example/old'));
  await pending;
  assert.equal(engine.sourceUrl, station('new').url);
  assert.equal(engine.state, 'playing');
});

test('cancelled directory searches do not retry other mirrors', async (t) => {
  const controller = new AbortController();
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url.endsWith('/servers')) return Response.json([{ name: 'a.example' }, { name: 'b.example' }]);
    attempts++;
    controller.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(SOURCES.rb.search({ q: 'jazz', signal: controller.signal }), { name: 'AbortError' });
  assert.equal(attempts, 1);
});

test('failed filter requests can be retried and successful results are reused', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/servers')) return Response.json([{ name: 'a.example' }, { name: 'b.example' }]);
    return ++calls <= 2 ? new Response(null, { status: 503 }) : Response.json([{ name: 'jazz' }]);
  });
  await assert.rejects(SOURCES.rb.tags(), /503/);
  assert.deepEqual(await SOURCES.rb.tags(), [{ value: 'jazz', label: 'jazz' }]);
  await SOURCES.rb.tags();
  assert.equal(calls, 3);
});
