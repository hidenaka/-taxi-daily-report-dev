import { test, assert } from './run.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('a new service worker precaches fresh app files even while old HTTP responses are still fresh', async () => {
  const base = 'https://example.test/taxi/';
  const script = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const listeners = new Map();
  const stored = new Map();
  const changedFiles = ['review.html', 'js/featured-days.js', 'js/featured-days-view.js'];
  const latest = new Map(changedFiles.map(path => [new URL(path, base).href, 'corrected time ranking']));
  const cache = {
    async addAll(requests) {
      for (const input of requests) {
        const request = typeof input === 'string' ? new Request(new URL(input, base)) : input;
        // Browser HTTP cache can reuse its old max-age=600 response unless reload is requested.
        const content = request.cache === 'reload' ? latest.get(request.url) : 'old time ranking';
        stored.set(request.url, content);
      }
    },
    async add() {}
  };
  class BrowserRequest extends Request {
    constructor(input, options) { super(new URL(input, base), options); }
  }
  runInNewContext(script, {
    self: { addEventListener: (name, handler) => listeners.set(name, handler), skipWaiting() {} },
    caches: { open: async () => cache },
    Request: BrowserRequest,
    URL
  });
  let installed;
  listeners.get('install')({ waitUntil(promise) { installed = promise; } });
  await installed;
  for (const [url, content] of latest) assert.equal(stored.get(url), content, url);
});
