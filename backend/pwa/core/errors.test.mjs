// Очередь неотправленных ошибок: node --test backend/pwa/core/errors.test.mjs
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

const KEY = 'dc-client-errors';
const stored = new Map([['dca_access', 'токен']]);
const storage = {
  getItem: (k) => (stored.has(k) ? stored.get(k) : null),
  setItem: (k, v) => stored.set(k, String(v)),
  removeItem: (k) => stored.delete(k),
};
const listeners = {};
const on = (type, fn) => { (listeners[type] ||= []).push(fn); };
const browserLocks = navigator.locks;
const nav = { locks: browserLocks, onLine: true, userAgent: 'test' };
const stub = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
stub('localStorage', storage);
stub('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
stub('navigator', nav);
stub('location', { pathname: '/app/', hash: '#stock', origin: 'http://x' });
stub('window', { addEventListener: on });
stub('Element', class {});
stub('DocumentFragment', class {});
stub('document', { addEventListener: on, visibilityState: 'visible' });
stub('setInterval', () => 0); // минутный повтор вызывается в тесте через событие online

let reply; // что отвечает сервер: код или сбой связи
const sent = [];
stub('fetch', async (url, opts) => {
  sent.push(JSON.parse(opts.body).message);
  if (reply === 'down') throw new TypeError('Failed to fetch');
  return { status: await reply };
});

let n = 0;
const failure = () => new TypeError('сбой ' + String(n++).replace(/\d/g, (d) => 'абвгдежзик'[d])); // цифры сборщик считает одной подписью
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'истекло ожидание состояния очереди');
    await tick();
  }
}
const queued = () => JSON.parse(stored.get(KEY) || '[]');
/** Новая копия модуля — как новое открытие вкладки. */
const open = async () => {
  listeners.online = [];
  listeners.visibilitychange = [];
  const m = await import(`./errors.js?${Math.random()}`);
  const online = [...listeners.online];
  return { ...m, online: async () => { online.forEach((f) => f()); await tick(); await tick(); } };
};

beforeEach(() => { stored.delete(KEY); sent.length = 0; reply = 204; nav.onLine = true; });

test('без сети: ошибка не падает и ложится в очередь, с сетью уходит и очередь пуста', async () => {
  const { reportError, online } = await open();
  nav.onLine = false;
  reportError(failure());
  assert.equal(sent.length, 0);
  assert.equal(queued().length, 1);
  nav.onLine = true;
  await online();
  assert.equal(sent.length, 1);
  assert.equal(stored.has(KEY), false);
});

test('обрыв при отправке: запись в очереди одна и после повторной неудачи', async () => {
  const { reportError, online } = await open();
  reply = 'down';
  reportError(failure());
  await tick(); await tick();
  assert.equal(queued().length, 1);
  await online();
  await online();
  assert.equal(sent.length, 3, 'первая отправка и две попытки');
  assert.equal(queued().length, 1, 'запись не задвоилась');
  reply = 204;
  await online();
  assert.equal(sent.length, 4);
  assert.equal(stored.has(KEY), false);
  await online();
  assert.equal(sent.length, 4, 'отправленное не уходит повторно');
});

test('очередь не больше 20, лишние отбрасываются', async () => {
  const { reportError } = await open();
  nav.onLine = false;
  for (let i = 0; i < 25; i++) reportError(failure());
  assert.equal(queued().length, 20);
});

test('очередь переживает закрытие вкладки', async () => {
  const first = await open();
  nav.onLine = false;
  first.reportError(failure());
  const [saved] = queued();
  nav.onLine = true;
  const second = await open();
  await second.online();
  assert.deepEqual(sent, [saved.message]);
  assert.equal(stored.has(KEY), false);
});

test('испорченная запись в хранилище не ломает запуск', async () => {
  stored.set(KEY, '{не json');
  const { online } = await open();
  await online();
  assert.equal(sent.length, 0);
});

test('старый сервер (404): очередь очищена, больше не шлём', async () => {
  const { reportError, online } = await open();
  nav.onLine = false;
  reportError(failure());
  nav.onLine = true;
  reply = 404;
  await online();
  assert.equal(stored.has(KEY), false);
  reportError(failure());
  assert.equal(sent.length, 1);
});

test('онлайн и медленный экран: HTTP 429 и 5xx сохраняются до успешного повтора', async () => {
  const { reportError, reportSlow, online } = await open();
  reply = 429;
  reportError(failure());
  await tick();
  const [head] = queued();
  assert.ok(head, 'HTTP 429 оставляет отчёт в хранилище');
  reply = 503;
  await online();
  assert.deepEqual(queued(), [head]);
  reply = 204;
  await online();
  assert.deepEqual(queued(), []);
  reply = 500;
  reportSlow(3200);
  await tick();
  assert.equal(queued()[0].name, 'SlowScreen');
  reply = 201;
  await online();
  assert.deepEqual(queued(), []);
});

test('закрытие с незавершённым POST: новая вкладка перечитывает запись из хранилища', async () => {
  const first = await open();
  let finish;
  reply = new Promise(resolve => { finish = resolve; });
  try {
    first.reportError(failure());
    await until(() => sent.length === 1);
    const [pending] = queued();
    assert.ok(pending, 'запись должна быть сохранена до ответа на онлайн-отправку');
    const second = await open();
    await second.online();
    assert.deepEqual(sent, [pending.message], 'первый запрос ещё принадлежит живой вкладке');
    reply = 204;
    finish(503);
    await until(() => !queued().length);
    assert.deepEqual(sent, [pending.message, pending.message]);
  } finally {
    finish(503);
    await tick();
  }
});

test('online и visibilitychange при незавершённом POST не забирают запись дважды', async () => {
  const { reportError, online } = await open();
  nav.onLine = false;
  reportError(failure());
  nav.onLine = true;
  let finish;
  reply = new Promise(resolve => { finish = resolve; });
  try {
    await online();
    for (const flush of listeners.visibilitychange) flush();
    await online();
    assert.equal(sent.length, 1);
    assert.equal(queued().length, 1, 'ожидающий подтверждения POST по-прежнему занимает место');
  } finally {
    finish(201);
    await tick();
  }
  assert.deepEqual(queued(), []);
});

test('неповторяемый HTTP 400 или 403 не блокирует отправку следующей записи', async () => {
  for (const status of [400, 403]) {
    const { reportError, online } = await open();
    nav.onLine = false;
    reportError(failure());
    reportError(failure());
    const messages = queued().map(row => row.message);
    const start = sent.length;
    nav.onLine = true;
    reply = status;
    await online();
    assert.deepEqual(sent.slice(start), messages);
    assert.deepEqual(queued(), []);
  }
});

test('новые отчёты во время POST занимают оставшиеся места и сохраняют порядок при повторе', async () => {
  const { reportError, online } = await open();
  let finish;
  reply = new Promise(resolve => { finish = resolve; });
  try {
    for (let i = 0; i < 25; i++) reportError(failure());
    await until(() => queued().length === 20 && sent.length > 0);
    assert.equal(queued().length, 20);
    assert.equal(sent.length, 1);
  } finally {
    finish(429);
    await tick();
  }
  const pending = queued().map(row => row.message);
  assert.equal(pending.length, 20);
  assert.equal(sent[0], pending[0]);
  reply = 204;
  await online();
  await until(() => !queued().length);
  assert.deepEqual(sent.slice(1), pending);
  assert.deepEqual(queued(), []);
});

test('две вкладки сохраняют оба отчёта во время POST и один раз подтверждают каждую запись', async () => {
  const a = await open();
  const b = await open();
  const one = failure();
  const two = failure();
  let ack;
  reply = new Promise(resolve => { ack = resolve; });
  try {
    a.reportError(one);
    await tick(); await tick();
    b.reportError(two);
    await b.online();
    assert.deepEqual(queued().map(row => row.message), [one.message, two.message]);
    assert.deepEqual(sent, [one.message]);
    const fresh = await open();
    await fresh.online();
    assert.deepEqual(sent, [one.message]);
  } finally {
    reply = 204;
    ack(204);
    await tick(); await tick();
  }
  await until(() => !queued().length);
  assert.deepEqual(sent, [one.message, two.message]);
  assert.deepEqual(queued(), []);
});

test('старый массив и заполнение из двух вкладок делят один лимит 20', async () => {
  nav.onLine = false;
  stored.set(KEY, JSON.stringify([{ message: 'Старая запись', stack: 'кадр\nКонтекст действий:\nчужой след' }]));
  const a = await open();
  const b = await open();
  for (let i = 0; i < 30; i++) (i % 2 ? a : b).reportError(failure());
  await until(() => queued().length === 20);
  assert.equal(queued()[0].message, 'Старая запись');
  assert.equal(JSON.stringify(queued()).includes('чужой след'), false);
  const expected = queued().map(row => row.message);
  nav.onLine = true;
  await Promise.all([a.online(), b.online()]);
  await until(() => !queued().length);
  assert.deepEqual(sent, expected);
});
