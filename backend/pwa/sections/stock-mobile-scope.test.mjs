import assert from 'node:assert/strict';
import test from 'node:test';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

globalThis.location = { pathname: '/app/' };
for (const name of ['localStorage', 'sessionStorage']) {
  Object.defineProperty(globalThis, name, { value: memoryStorage(), configurable: true });
}

const { resetRequestScope, session } = await import('../core/api.js');
const { loadZones, zoneNow } = await import('../core/zone.js');
const { createStockScope } = await import('./stock-mobile-scope.js');
const cancelled = { name: 'AbortError', sessionCancelled: true };

function enter() {
  session.user = { id: 'кладовщик', organizationId: 'А' };
  session.access = 'synthetic';
  resetRequestScope();
  return createStockScope();
}

test('Склад · обновление токена в прежнем сеансе сохраняет выбор и общий запрос', async () => {
  const scope = enter();
  scope.lastIssue = 'Цех А';
  const first = scope.once('departments', async () => ['Цех А']);
  session.access = 'refreshed';
  session.user = { ...session.realUser, displayName: 'Сотрудник' };
  assert.equal(scope.current(), true);
  assert.equal(scope.lastIssue, 'Цех А');
  const second = scope.once('departments', () => assert.fail('Повтор запроса'));
  assert.deepEqual(await Promise.all([first, second]), [['Цех А'], ['Цех А']]);
});

for (const [field, value] of [['id', 'другой'], ['organizationId', 'Б'], ['organizationId', null]]) {
  test(`Склад · смена ${field} на ${value} изолирует получателя и поздний ответ`, async () => {
    const first = enter();
    first.lastIssue = 'Цех А';
    first.feedKind = 'in';
    let resolve;
    const pending = first.once('departments', () => new Promise(done => { resolve = done; }));
    const previous = session.realUser;
    session.user = { ...previous, [field]: value };
    const next = createStockScope();
    assert.equal(next.lastIssue, null);
    assert.equal(next.feedKind, 'out');
    assert.deepEqual(await next.once('departments', async () => ['Цех Б']), ['Цех Б']);
    resolve(['Цех А']);
    await assert.rejects(pending, cancelled);
    assert.equal(first.current(), false);
    assert.throws(() => first.once('departments', () => assert.fail('Старый запрос')), cancelled);
    assert.deepEqual(await next.once('departments', () => assert.fail('Повтор запроса')), ['Цех Б']);
    session.user = previous;
    assert.equal(first.current(), false);
  });
}

test('Склад · новый вход с тем же ID и фирмой прекращает предыдущий сеанс', () => {
  const first = enter();
  const user = session.realUser;
  session.clear();
  session.user = user;
  session.access = 'synthetic';
  const next = createStockScope();
  assert.throws(first.check, cancelled);
  assert.equal(next.current(), true);
});

test('Склад · неудавшаяся загрузка справочника допускает повтор', async () => {
  const scope = enter();
  await assert.rejects(scope.once('orders', async () => { throw new Error('Сеть'); }), /Сеть/);
  assert.deepEqual(await scope.once('orders', async () => ['Заказ А']), ['Заказ А']);
});

test('Склад · отменённый запрос складов не сбрасывает новый список той же учётки в другой фирме', async t => {
  enter();
  let resolve;
  const waiting = new Promise(done => { resolve = done; });
  const reply = prefix => Response.json({ items: [{ id: prefix + '1' }, { id: prefix + '2' }] });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path);
    return requests.length === 1 ? waiting : reply('Б');
  });
  const first = loadZones();
  session.user = { ...session.realUser, organizationId: 'Б' };
  resetRequestScope();
  const second = loadZones();
  resolve(reply('А'));
  await assert.rejects(first, cancelled);
  assert.deepEqual(await second, [{ id: 'Б1' }, { id: 'Б2' }]);
  assert.equal(zoneNow(), 'Б1');
  assert.equal(loadZones(), second);
  assert.deepEqual(requests, ['/api/stock/zones', '/api/stock/zones']);
});

test('Склад · смена фирмы до выдачи сохранённого результата или ошибки отменяет оба ожидания', async () => {
  const scope = enter();
  await scope.once('departments', async () => ['Цех А']);
  const cached = scope.once('departments', () => assert.fail('Повтор запроса'));
  const failed = scope.once('orders', async () => { throw new Error('Сеть'); });
  session.user = { ...session.realUser, organizationId: 'Б' };
  await Promise.all([assert.rejects(cached, cancelled), assert.rejects(failed, cancelled)]);
});
