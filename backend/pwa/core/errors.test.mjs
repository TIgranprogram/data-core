// Очередь неотправленных ошибок: node --test backend/pwa/core/errors.test.mjs
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

const OLD = 'dc-client-errors', KEY = 'dc-client-error-events';
const token = sub => 'test.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.test';
const stored = new Map([['dca_access', token('A')]]);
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
const sent = [], requests = [];
stub('fetch', async (url, opts) => {
  const body = JSON.parse(opts.body);
  sent.push(body.message);
  requests.push({ url, body });
  if (reply === 'down') throw new TypeError('Failed to fetch');
  const answer = await reply;
  if (answer instanceof Response) return answer;
  return new Response(answer === 200 ? JSON.stringify({ eventId: body.eventId }) : null, { status: answer });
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

beforeEach(() => { stored.delete(KEY); stored.delete(OLD); stored.set('dca_access', token('A')); sent.length = requests.length = 0; reply = 200; nav.onLine = true; });

test('необработанный сбой ждёт отдельного подтверждения карточки разбора', async () => {
  const tab = await open();
  reply = 400;
  tab.reportError(failure(), { kind: 'unhandled' });
  await until(() => requests.length === 1);
  await tab.online();
  const [row] = queued();
  assert.deepEqual(row.exception, { source: 'web', stage: 'ui', code: 'WEB_ACTION_FAILED', attempts: 1 });
  reply = 200;
  await tab.online();
  assert.equal(queued()[0].eventId, row.eventId);
  reply = new Response(JSON.stringify({ eventId: row.eventId }), { headers: { 'X-DataCore-Exception': 'recorded' } });
  await tab.online();
  await until(() => queued().length === 0);
});

test('старая версия сервера получает обычную диагностику за неподтверждённым исключением', async () => {
  const tab = await open();
  nav.onLine = false;
  tab.reportError(failure(), { kind: 'unhandled' });
  tab.reportError(failure());
  await until(() => queued().length === 2);
  const ids = queued().map(row => row.eventId);
  nav.onLine = true;
  await tab.online();
  await until(() => queued().length === 1);
  assert.deepEqual(requests.map(request => request.body.eventId), ids);
  assert.equal(queued()[0].eventId, ids[0]);
});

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
  reply = 200;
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
  await browserLocks.request(OLD, () => {});
  assert.equal(queued().length, 20);
});

test('очередь переживает закрытие вкладки', async () => {
  const first = await open();
  nav.onLine = false;
  first.reportError(failure());
  await browserLocks.request(OLD, () => {});
  const [saved] = queued();
  nav.onLine = true;
  const second = await open();
  await second.online();
  assert.deepEqual(sent, [saved.message]);
  assert.equal(stored.has(KEY), false);
});

test('испорченная запись в хранилище не ломает запуск', async () => {
  stored.set(OLD, '{не json');
  const { online } = await open();
  await online();
  assert.equal(sent.length, 0);
});

test('старый сервер: 404 и прежний 204 оставляют запись, клиент не пишет по старому адресу', async () => {
  const { reportError, online } = await open();
  nav.onLine = false;
  reportError(failure());
  const [saved] = queued();
  nav.onLine = true;
  for (const status of [404, 204]) {
    reply = status;
    await online();
    assert.deepEqual(queued(), [saved]);
  }
  reply = 200;
  await online();
  assert.equal(stored.has(KEY), false);
  assert.deepEqual(requests.map(req => req.url), Array(3).fill('/api/client-errors/events'));
  assert.deepEqual(requests.map(req => req.body.eventId), Array(3).fill(saved.eventId));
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
  reply = 200;
  await online();
  assert.deepEqual(queued(), []);
  reply = 500;
  reportSlow(3200);
  await tick();
  assert.equal(queued()[0].name, 'SlowScreen');
  reply = 200;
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
    reply = 200;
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
    finish(200);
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
    await browserLocks.request(OLD, () => {});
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
  reply = 200;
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
    reply = 200;
    ack(200);
    await tick(); await tick();
  }
  await until(() => !queued().length);
  assert.deepEqual(sent, [one.message, two.message]);
  assert.deepEqual(queued(), []);
});

test('старый массив и заполнение из двух вкладок делят один лимит 20', async () => {
  nav.onLine = false;
  stored.set(OLD, JSON.stringify([{ message: 'Старая запись', stack: 'кадр\nКонтекст действий:\nчужой след' }]));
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

test('квитанция обязана подтвердить UUID, включая повтор после потерянного ответа в другой вкладке', async () => {
  const first = await open();
  const oldLocalId = 'a07ef925-afa8-4199-8c24-6248f4fe3c2e';
  stored.set(OLD, JSON.stringify([{ message: 'Старая сохранённая ошибка', localId: oldLocalId }]));
  reply = 'down'; // сервер мог уже сохранить первую попытку
  await first.online();
  const [saved] = queued();
  assert.equal(saved.eventId, oldLocalId);
  assert.equal(saved.owner, 'A');
  assert.equal(stored.has(OLD), false);
  const reopened = await open();
  for (const value of ['{', '{}', '{"eventId":"чужой"}', JSON.stringify({ eventId: saved.eventId, message: 'лишнее поле' })]) {
    reply = new Response(value, { status: 200 });
    await reopened.online();
    assert.deepEqual(queued(), [saved]);
  }
  reply = 200;
  await reopened.online();
  assert.deepEqual(queued(), []);
  assert.equal(requests.length, 6);
  for (const req of requests) {
    assert.deepEqual(req.body, { message: saved.message, eventId: saved.eventId });
    assert.equal(req.url, '/api/client-errors/events');
  }
});

test('старые строки без UUID получают разные UUID v4, сохраняемые при 401 и перезагрузке', async () => {
  stored.set(OLD, JSON.stringify([{ message: 'одна' }, { message: 'другая', localId: 'a'.repeat(32) }]));
  const app = await open();
  reply = 401;
  await app.online();
  const ids = queued().map(row => row.eventId);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(new Set(ids).size, 2);
  const b = await open();
  reply = 200;
  await b.online();
  assert.deepEqual(requests.map(req => req.body.eventId), [ids[0], ...ids]);
  assert.deepEqual(queued(), []);
});

test('Retry-After для владельца действует между вкладками, другой владелец может отправить свой отчёт', async () => {
  const a = await open();
  reply = new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  a.reportError(failure());
  await until(() => queued()[0]?.retryAt > Date.now());
  const [pending] = queued();
  const b = await open();
  reply = 200;
  await b.online();
  assert.equal(requests.length, 1);
  stored.set('dca_access', token('B'));
  b.reportError(failure());
  await until(() => requests.length === 2 && queued().length === 1);
  assert.equal(queued()[0].eventId, pending.eventId);
  stored.set('dca_access', token('A'));
  const now = Date.now;
  try {
    Date.now = () => pending.retryAt + 1;
    await b.online();
    assert.equal(requests[2].body.eventId, pending.eventId);
    assert.equal('retryAt' in requests[2].body, false);
    assert.deepEqual(queued(), []);
  } finally { Date.now = now; }
});

test('остановка после копирования старого массива не дублирует событие при следующем открытии', async () => {
  stored.set(OLD, JSON.stringify([{ message: 'Скопировать один раз' }]));
  const first = await open();
  const remove = storage.removeItem;
  storage.removeItem = key => {
    if (key === OLD) throw new Error('остановка после сохранения новой очереди');
    return remove(key);
  };
  try {
    await first.online();
    assert.equal(requests.length, 0);
    assert.equal(queued().length, 1);
    assert.equal(JSON.parse(stored.get(OLD))[0].eventId, queued()[0].eventId);
  } finally { storage.removeItem = remove; }
  const id = queued()[0].eventId;
  const second = await open();
  reply = 404;
  await second.online();
  assert.equal(stored.has(OLD), false);
  stored.delete(OLD); // устаревшая вкладка очищает прежнюю очередь после своего HTTP 204
  assert.deepEqual(queued().map(row=>row.eventId), [id]);
  reply = 200;
  await second.online();
  assert.deepEqual(requests.map(r => r.body.eventId), [id, id]);
  assert.deepEqual(queued(), []);
});
