import test from 'node:test';
import assert from 'node:assert/strict';
import { createResetService } from '../functions/src/password-reset.js';

function setup() {
  let clock = Date.UTC(2026, 11, 19, 1);
  const account = {
    uid: 'member', email: 'kt@taxi.local', providerData: [{ providerId: 'password' }],
    tokensValidAfterTime: 'Sat, 19 Dec 2026 00:00:00 GMT',
  };
  const records = new Map([
    ['adminUids/operator', {}], ['users/member', { userId: 'KT' }],
  ]);
  const updates = [];
  const db = {
    doc(path) {
      return {
        path,
        async get() {
          const data = records.get(path);
          return { exists: data !== undefined, data: () => data };
        },
      };
    },
    async runTransaction(callback) {
      const result = serial.then(() => callback({
        get: ref => ref.get(),
        set: (ref, value) => records.set(ref.path, value),
        delete: ref => records.delete(ref.path),
      }));
      serial = result.catch(() => {});
      return result;
    },
  };
  let serial = Promise.resolve();
  const auth = {
    async verifyIdToken(id, checkRevoked) {
      assert.equal(checkRevoked, true);
      if (id === 'invalid') throw new Error('revoked');
      return { uid: id, firebase: { sign_in_provider: 'password' } };
    },
    async getUserByEmail(email) {
      assert.equal(email, 'kt@taxi.local');
      return account;
    },
    async getUser(uid) {
      assert.equal(uid, account.uid);
      return account;
    },
    async updateUser(uid, changes) { updates.push({ uid, changes }); },
  };
  const service = createResetService({ auth, db, now: () => clock });
  const issue = (id = 'operator', user = 'kt', verified = true) =>
    service.issue(id, user, verified);
  const submit = (token, password = 'example-2026') => service.complete(token, password);
  return { issue, submit, records, updates, account, auth, advance(ms) { clock += ms; } };
}

const day = 24 * 60 * 60 * 1000;

test('only a verified admin may issue for a registered member', async () => {
  const { issue, records, account } = setup();
  await assert.rejects(issue('invalid'), { status: 401 });
  await assert.rejects(issue('member'), { status: 403 });
  await assert.rejects(issue('operator', 'kt', false), { status: 400 });
  for (const id of ['user_sample', 'admin', 'x/y', '']) {
    await assert.rejects(issue('operator', id), { status: 400 });
  }
  account.disabled = true;
  await assert.rejects(issue(), { status: 404 });
  account.disabled = false;
  records.set('adminUids/member', {});
  await assert.rejects(issue(), { status: 403 });
});

test('legacy two-letter ID, no raw token stored, expires precisely at 24 hours', async () => {
  const { issue, submit, records, advance, updates } = setup();
  const link = await issue('operator', ' KT ');
  assert.equal(link.expiresAt, Date.UTC(2026, 11, 20, 1));
  assert.ok(!JSON.stringify([...records]).includes(link.token.split('.').at(-1)));
  advance(day);
  await assert.rejects(submit(link.token), { status: 410 });
  assert.equal(updates.length, 0);
});

test('reissuing invalidates old link, malformed or weak submissions cannot consume a link', async () => {
  const { issue, submit, advance, updates } = setup();
  const first = await issue();
  const second = await issue();
  assert.notEqual(first.token, second.token);
  await assert.rejects(submit(first.token), { status: 410 });
  await assert.rejects(submit('invalid'), { status: 410 });
  await assert.rejects(submit(second.token, 'short'), { status: 400 });
  advance(day - 1);
  await submit(second.token);
  await assert.rejects(submit(second.token), { status: 410 });
  assert.deepEqual(updates, [{ uid: 'member', changes: { password: 'example-2026' } }]);
});

test('concurrent submissions can only change the password once', async () => {
  const { issue, submit, updates } = setup();
  const { token } = await issue();
  const results = await Promise.allSettled([submit(token), submit(token)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(updates.length, 1);
});

test('role changes, disabled accounts and changed credentials invalidate a pending reset', async () => {
  for (const change of [
    ({ records }) => records.delete('adminUids/operator'),
    ({ records }) => records.set('adminUids/member', {}),
    ({ records }) => records.set('users/member', { userId: 'other' }),
    ({ account }) => { account.disabled = true; },
    ({ account }) => { account.tokensValidAfterTime = 'Sun, 20 Dec 2026 00:00:00 GMT'; },
  ]) {
    const state = setup();
    const { token } = await state.issue();
    change(state);
    await assert.rejects(state.submit(token));
    assert.equal(state.updates.length, 0);
  }
});

test('credential service failure does not make the same token usable twice', async () => {
  const { auth, issue, submit, advance } = setup();
  const { token } = await issue();
  auth.updateUser = async () => { throw new Error('ambiguous failure'); };
  await assert.rejects(submit(token), { status: 503 });
  await assert.rejects(submit(token), { status: 410 });
  await assert.rejects(issue(), { status: 409 });
  advance(60000);
  assert.notEqual((await issue()).token, token);
});

test('previewing a URL never consumes it and a request without admin credentials cannot issue', async () => {
  const { handleReset } = await import('../functions/src/reset-http.js');
  const headers = {};
  const response = {
    set(key, value) { headers[key] = value; },
    type() { return this; },
    send(body) { this.html = body; },
    status(code) { this.code = code; return this; },
    json(data) { this.data = data; },
  };
  await handleReset({ method: 'GET' }, response, {}, 'taxi-dailydata');
  assert.match(response.html, /https:\/\/app\.taxicabis\.com\/login.html/);
  assert.match(headers['Cache-Control'], /no-store/);
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.ok(!response.html.includes('__NONCE__'));
  const req = {
    method: 'POST', is: () => true, headers: {}, rawBody: Buffer.from('{}'),
    body: { action: 'issue', userId: 'kt', verified: true },
  };
  await handleReset(req, response, {}, 'taxi-dailydata-dev');
  assert.equal(response.code, 401);
});
