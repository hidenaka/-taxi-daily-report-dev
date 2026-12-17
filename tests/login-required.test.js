import { readFile } from 'node:fs/promises';
import { test, assert } from './run.js';

const moduleUrl = (source) => 'data:text/javascript,' + encodeURIComponent(source);

test('a missing or anonymous Firebase session cannot open Cabis or read a stored user ID', async () => {
  const sourceFile = new URL('../js/firebase-auth.js', import.meta.url);
  const stub = {
    auth: { currentUser: null, authStateReady: async () => {} },
    listeners: new Set(),
    anonymousSignIns: 0,
  };
  globalThis.cabisAuthTest = stub;
  const stored = new Map([['taxi_user_id', 'user_sample'], ['taxi_view_as', 'driver_a']]);
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  };
  globalThis.document = { body: { style: {} } };
  const redirects = [];
  globalThis.location = {
    pathname: '/-taxi-daily-report-dev/tools/arrivals.html',
    search: '?terminal=3',
    hash: '',
    replace: (url) => redirects.push(url),
  };
  const modules = {
    './firebase-init.js': moduleUrl('export const { auth } = globalThis.cabisAuthTest; export const db = {};'),
    'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js': moduleUrl(`
      const stub = globalThis.cabisAuthTest;
      export function onAuthStateChanged(_, listener) {
        stub.listeners.add(listener);
        return () => stub.listeners.delete(listener);
      }
      export function signInAnonymously() {
        stub.anonymousSignIns++;
        return { user: { isAnonymous: true, uid: 'guest' } };
      }
      export const createUserWithEmailAndPassword = () => {};
      export const signInWithEmailAndPassword = () => {};
      export const signOut = () => {};
    `),
    'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js': moduleUrl(`
      export const doc = () => {};
      export const setDoc = async () => {};
      export const getDoc = async () => ({ exists: () => false });
      export const updateDoc = async () => {};
      export const serverTimestamp = () => {};
    `),
  };
  const source = (await readFile(sourceFile, 'utf8')).replace(
    /from (['"])([^'"]+)\1/g, (_, quote, specifier) =>
      `from ${quote}${modules[specifier] || new URL(specifier, sourceFile)}${quote}`
  );
  const cabis = await import(moduleUrl(source));

  assert.equal(await cabis.initAuth(), null);
  assert.equal(stub.anonymousSignIns, 0);
  assert.equal(cabis.getUserId(), null);
  await assert.rejects(cabis.waitForAuth(), /login required/i);

  stub.auth.currentUser = { isAnonymous: true, uid: 'old-guest' };
  assert.equal(await cabis.initAuth(), null);
  assert.equal(cabis.getCurrentUser(), null);
  assert.equal(await cabis.requireLogin(), null);
  assert.equal(redirects.length, 1);
  assert.equal(redirects[0], '../login.html?next=tools%2Farrivals.html%3Fterminal%3D3');

  const registered = { isAnonymous: false, email: 'driver_b@taxi.local', uid: 'driver-b' };
  stub.auth.currentUser = null;
  stored.set('taxi_user_id', 'driver_b');
  stored.delete('taxi_view_as');
  const pendingLoginCheck = cabis.requireLogin();
  await Promise.resolve();
  assert.equal(stub.listeners.size, 2);
  stub.auth.currentUser = registered;
  for (const listener of [...stub.listeners]) await listener(registered);
  assert.equal(await pendingLoginCheck, registered);
  assert.equal(await cabis.waitForAuth(), registered);
  assert.equal(cabis.getUserId(), 'driver_b');
  assert.equal(redirects.length, 1);

  stub.auth.currentUser = null;
  for (const listener of stub.listeners) await listener(null);
  assert.equal(cabis.getUserId(), null);
  assert.equal(redirects.length, 2);
});

test('post-login links stay in the app and preserve a report or tool URL', async () => {
  const { getPostLoginPath, buildLoginRedirectUrl } = await import('../js/login-routing.js');
  assert.equal(getPostLoginPath('detail.html?date=2026-12-17#trip-1'), 'detail.html?date=2026-12-17#trip-1');
  assert.equal(getPostLoginPath('tools/index.html'), 'tools/index.html');
  assert.equal(getPostLoginPath('https://example.net/'), 'index.html');
  assert.equal(getPostLoginPath('//example.net/index.html'), 'index.html');
  assert.equal(getPostLoginPath('../index.html'), 'index.html');
  assert.equal(buildLoginRedirectUrl({ pathname: '/-taxi-daily-report-dev/', search: '', hash: '' }), 'login.html');
});
