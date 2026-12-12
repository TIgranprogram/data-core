import assert from 'node:assert/strict';
import test from 'node:test';

const storage = () => {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: key => entries.delete(key),
  };
};
Object.defineProperties(globalThis, {
  location: { value: { pathname: '/app/', hash: '', origin: 'http://local.test' } },
  localStorage: { value: storage() },
  sessionStorage: { value: storage() },
});
const { api, events, login, session, setConfirmToken } = await import('./api.js');
const token = (sub, instance) => 'fixture.' + Buffer.from(JSON.stringify({ sub, instance })).toString('base64url') + '.fixture';
const json = (body, status = 200) => Response.json(body, { status });
const path = '/supply/requests/fixture';

test('выход прекращает ожидание, даже если сотрудник входит под тем же именем', async () => {
  const sends = [];
  let entered = 0;
  const waits = [];
  let markWaiting;
  const waiting = new Promise(resolve => { markWaiting = resolve; });
  events.onWait = (...state) => { waits.push(state); if (state[0]) markWaiting(); };
  globalThis.fetch = async (url, opts) => {
    if (url === '/api/auth/login') {
      entered++;
      return json({ access: token('A', entered), refresh: 'fixture-refresh', user: { id: 'A' } });
    }
    sends.push(opts.headers.Authorization);
    throw new TypeError('Нет связи');
  };
  await login('A', 'fixture');
  const change = api(path, { method: 'PATCH', body: { qty: 12, expectedQty: 7 } });
  const cancelled = assert.rejects(change, { name: 'AbortError', sessionCancelled: true });
  await waiting;
  session.clear();
  await login('A', 'fixture');
  await cancelled;
  assert.deepEqual(sends, ['Bearer ' + token('A', 1)]);
  assert.deepEqual(waits, [[true, false], [false, false]]);
});

test('новый вход не ждёт старый GET и его поздний 401 не завершает новый сеанс', async () => {
  let calls = 0;
  let resolveOld;
  let authLost = 0;
  events.onAuthLost = () => { authLost++; };
  globalThis.fetch = async (url, opts) => {
    if (url === '/api/auth/login') {
      const { username } = JSON.parse(opts.body);
      return json({ access: token(username, 1), refresh: 'fixture-refresh', user: { id: username } });
    }
    calls++;
    if (calls === 1) return new Promise(resolve => { resolveOld = resolve; });
    return json({ owner: 'B' });
  };
  await login('A', 'fixture');
  const old = api(path);
  const rejected = assert.rejects(old, { name: 'AbortError', sessionCancelled: true });
  session.clear();
  await login('B', 'fixture');
  assert.deepEqual(await api(path), { owner: 'B' });
  resolveOld(json({}, 401));
  await rejected;
  assert.equal(calls, 2);
  assert.equal(authLost, 0);
  assert.equal(session.realUser.id, 'B');
});

test('окончание старого подтверждения не снимает новое', async () => {
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    if (url === '/api/auth/login') {
      const { username } = JSON.parse(opts.body);
      return json({ access: token(username, 1), refresh: 'fixture-refresh', user: { id: username } });
    }
    seen.push(opts.headers['X-Confirm-Token']);
    return json({});
  };
  await login('A', 'fixture');
  const finishA = setConfirmToken('fixture-A');
  await login('B', 'fixture');
  const finishB = setConfirmToken('fixture-B');
  finishA();
  await api(path, { method: 'DELETE' });
  finishB();
  await api(path, { method: 'DELETE' });
  assert.deepEqual(seen, ['fixture-B', undefined]);
});
