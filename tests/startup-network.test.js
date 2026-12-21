import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('protected screens include an inline retry before any modules can stall', () => {
  for (const dir of ['', 'tools/']) {
    for (const name of readdirSync(new URL('../' + dir, import.meta.url))) {
      if (!name.endsWith('.html')) continue;
      const html = read(dir + name);
      if (!/body\s*\{[^}]*visibility:\s*hidden/.test(html) && !['groups.html', 'tools/radar.html'].includes(dir + name)) continue;
      assert.match(html, /<body>\s*<div id="cabisStartup"[^>]*>[\s\S]*?location\.reload\(\)/, dir + name);
      assert.ok(html.includes('src="' + (dir ? '../' : './') + 'js/startup.js"'), dir + name);
    }
  }
});

function worker() {
  const scope = 'https://example.test/app/';
  const handlers = {};
  const cache = new Map();
  const misses = [];
  const key = request => new URL(request.url || request, scope).href;
  const store = {
    match: async request => cache.get(key(request)),
    addAll: async requests => requests.forEach(request => cache.set(key(request), key(request))),
    add: async () => {},
  };
  class LocalRequest extends Request {
    constructor(path, options) { super(new URL(path, scope), options); }
  }
  // Production rewrites JS precache URLs. Module-to-module imports stay unversioned.
  const source = read('sw.js').replace(/'(\.\/[^']+\.js)'/g, "'$1?b=release'");
  runInNewContext(source, {
    self: { registration: {scope}, location: new URL('sw.js',scope), addEventListener:(k,v)=>handlers[k]=v, skipWaiting(){} },
    caches:{open:async()=>store, match:store.match},
    URL, Request:LocalRequest, fetch:async req=>{misses.push(req.url);throw new Error('offline');},
  });
  let ready;
  handlers.install({waitUntil(p){ready=p;}});
  return async (path, mode='navigate') => {
    await ready;
    let response;
    handlers.fetch({request:{url:key(path),mode,method:'GET'}, respondWith(p){response=p;}, waitUntil(){}});
    return response;
  };
}

test('known navigation paths use the cached HTML shell even with a date, invite or redirect', async () => {
  const get = worker();
  for (const path of ['input.html?date=2026-12-20','?company=sample','login.html?next=calendar.html','tools/arrivals.html?terminal=2']) {
    assert.equal(await get(path), new URL(path.split('?')[0], 'https://example.test/app/').href);
  }
  assert.equal(await get('tools/'), 'https://example.test/app/tools/index.html');
});

test('only plain module imports can reuse this release’s precached JS', async () => {
  const get = worker();
  assert.equal(await get('js/firebase-auth.js','cors'), 'https://example.test/app/js/firebase-auth.js?b=release');
  assert.equal(await get('js/firebase-auth.js?b=other','cors'), undefined);
  assert.equal(await get('https://other.test/app/input.html?date=x'), undefined);
  assert.equal(await get('admin.html?date=x'), undefined);
  assert.equal(await get('input.html?personal=1','cors'), undefined);
});

test('app update preserves the new service worker cache for the next weak connection', () => {
  assert.doesNotMatch(read('js/app-update.js'), /caches\.delete\(/);
});

test('a slow home data request exposes retry and removes the timer when complete', () => {
  const source = read('index.html');
  assert.match(source, /id="homeLoadRetry"/);
  assert.match(source, /clearTimeout\(homeLoadTimer\)/);
});
