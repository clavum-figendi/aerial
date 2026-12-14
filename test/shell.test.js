import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('offline shell covers every module and serves hash routes without caching streams', async () => {
  const scope = 'https://example.org/aerial/';
  const events = {};
  const files = new Set();
  const cache = {
    addAll: (urls) => urls.forEach((url) => files.add(url)),
    match: ({ url }) => files.has(url.split('#')[0]) ? 'cached' : undefined,
  };
  runInNewContext(readFileSync('www/sw.js', 'utf8'), {
    URL,
    self: {
      registration: { scope },
      addEventListener: (name, fn) => { events[name] = fn; },
      skipWaiting() {},
    },
    caches: { open: async () => cache },
    fetch: async () => { throw new Error('offline'); },
  });
  let pending;
  const waitUntil = (promise) => { pending = promise; };
  events.install({ waitUntil });
  await pending;
  for (const path of readdirSync('www/js', { recursive: true }).filter((name) => name.endsWith('.js'))) {
    assert.ok(files.has(scope + 'js/' + path), path);
  }
  const request = (url) => {
    let result;
    events.fetch({ request: { method: 'GET', url }, waitUntil, respondWith: (value) => { result = value; } });
    return result;
  };
  assert.equal(await request(scope + '#library'), 'cached');
  await pending;
  assert.equal(request(scope + 'stream.mp3'), undefined);
  assert.equal(request('https://example.org/other-app/index.html'), undefined);
});
