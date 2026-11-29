// node docs/crew/C284-document-routing/evidence/receipt-browser.mjs <абсолютный путь к mongod 4.4>
// withTestApp создаёт на loopback собственную реплику и проверяет PID до запуска приложения.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';

const message = 'Учебная ошибка восстановления квитанции';
const rateMessage = 'Учебная ошибка после лимита';
const queueKey = 'dc-client-error-events';
const usernameB = 'c284-second-user';
const passwordB = 'SyntheticSecond284';
const journal = [];
const until = async (fn, why) => {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await sleep(150);
  }
  throw new Error(why);
};

await withTestApp(async (origin, db, credentials) => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(15000);
    let mode = 'missing';
    const attempts = [];
    const modules = new Map();
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (['/app/core/errors.js', '/app/core/api.js'].includes(pathname)) {
        modules.set(pathname, response.body().then(bytes => createHash('sha256').update(bytes).digest('hex')));
      }
    });
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname !== '/api/client-errors/events' || request.method() !== 'POST') return route.continue();
      const body = request.postDataJSON();
      if (![message, rateMessage].includes(body.message)) return route.continue();
      const missing = mode === 'missing' && body.message === message;
      const lose = mode === 'lose' && body.message === message;
      const response = await route.fetch(missing ? { url: origin + '/api/client-errors/missing-events' } : {});
      const status = response.status();
      if (status === 200) assert.deepEqual(await response.json(), { eventId: body.eventId });
      const retryAfter = response.headers()['retry-after'];
      attempts.push({ message: body.message, eventId: body.eventId, status, lost: lose, retryAfter });
      if (lose) return route.abort('connectionreset');
      return route.fulfill({ response });
    });
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(credentials.TEST_ADMIN_USERNAME);
    await page.locator('input[name=password]').fill(credentials.TEST_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    for (const module of ['api.js', 'errors.js']) {
      const fingerprint = await modules.get('/app/core/' + module);
      const source = await readFile(new URL('../../../../backend/pwa/core/' + module, import.meta.url));
      assert.equal(fingerprint, createHash('sha256').update(source).digest('hex'));
      console.log(module + ' загружен Chromium: ' + fingerprint);
    }

    const authorizedPost = (path, body) => page.evaluate(async ({ path, body }) => {
      const { session } = await import('/app/core/api.js');
      return (await fetch('/api/' + path, { method: 'POST', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access,
      }, body: JSON.stringify(body) })).status;
    }, { path, body });
    const enter = (username, password) => page.evaluate(async ({ username, password }) => {
      const { login } = await import('/app/core/api.js');
      await login(username, password);
    }, { username, password });
    const trigger = text => page.evaluate(text => window.dispatchEvent(new CustomEvent('dc-garbage', { detail: text })), text);
    const wake = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
    const idle = () => page.evaluate(async () => {
      await navigator.locks.request('dc-client-errors-delivery', () => {});
    });
    const rows = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '[]'), queueKey);
    const records = db.collection('clienterrors');

    assert.equal(await authorizedPost('admin/users', { username: usernameB, password: passwordB, role: 'user' }), 201);
    assert.equal(await authorizedPost('client-errors', { message: 'Учебный прежний клиент', kind: 'action' }), 204);
    assert.equal(await records.countDocuments({ message: 'Учебный прежний клиент' }), 1);
    journal.push('Прежний POST вернул 204 и записал одну ошибку');

    await trigger(message);
    await until(() => attempts.some(a => a.message === message && a.status === 404), 'Нет 404 на отсутствующем маршруте');
    await idle();
    const pending = (await rows()).find(row => row.message === message);
    assert.ok(pending?.eventId && pending.owner);
    assert.equal(await records.countDocuments({ eventId: pending.eventId }), 0);
    journal.push('Новый Chromium получил реальный Nest 404 на отсутствующем пути и сохранил очередь');

    mode = 'lose';
    await wake();
    await until(() => attempts.some(a => a.lost && a.status === 200), 'Не прошла запись до обрыва ответа');
    await idle();
    assert.equal((await rows()).find(row => row.message === message)?.eventId, pending.eventId);
    assert.equal(await records.countDocuments({ eventId: pending.eventId }), 1);
    journal.push('После записи в Mongo сервер вернул 200. Обрыв ответа оставил тот же UUID в localStorage');

    mode = 'pass';
    const before = attempts.filter(a => a.message === message).length;
    await enter(usernameB, passwordB);
    await wake();
    await idle();
    assert.equal(attempts.filter(a => a.message === message).length, before);
    assert.equal((await rows()).find(row => row.message === message)?.owner, pending.owner);
    await enter(credentials.TEST_ADMIN_USERNAME, credentials.TEST_ADMIN_PASSWORD);
    await wake();
    await until(async () => !(await rows()).some(row => row.eventId === pending.eventId), 'Настоящая квитанция не убрала повтор');
    assert.deepEqual(attempts.filter(a => a.message === message).map(a => a.status), [404, 200, 200]);
    assert.equal(attempts.filter(a => a.message === message).every(a => a.eventId === pending.eventId), true);
    assert.equal(await records.countDocuments({ eventId: pending.eventId }), 1);
    journal.push('Другая сессия удержала событие, исходный пользователь получил квитанцию. В Mongo по-прежнему 1 строка');

    let fillStatus;
    for (let i = 0; i < 22; i++) {
      fillStatus = await authorizedPost('client-errors/events', { eventId: crypto.randomUUID(), message: 'Учебное заполнение лимита', kind: 'action' });
      if (fillStatus === 429) break;
      assert.equal(fillStatus, 200);
    }
    assert.equal(fillStatus, 429);
    await trigger(rateMessage);
    await until(() => attempts.some(a => a.message === rateMessage && a.status === 429), 'Нет ограничения нового события');
    await idle();
    const limited = (await rows()).find(row => row.message === rateMessage);
    assert.ok(limited?.retryAt > Date.now());
    assert.equal(attempts.find(a => a.message === rateMessage).retryAfter, '60');
    assert.equal(await records.countDocuments({ eventId: limited.eventId }), 0);
    await wake();
    await idle();
    assert.equal(attempts.filter(a => a.message === rateMessage).length, 1);
    // Проверяем оба естественных окна: серверное и сохранённый в Chromium Retry-After.
    await sleep(Math.max(0, limited.retryAt - Date.now()) + 250);
    await wake();
    await until(async () => !(await rows()).some(row => row.eventId === limited.eventId), 'Нет подтверждения после окончания лимита');
    assert.equal(await records.countDocuments({ eventId: limited.eventId }), 1);
    assert.deepEqual(attempts.filter(a => a.message === rateMessage).map(a => a.status), [429, 200]);
    journal.push('Настоящий 429 и Retry-After=60 сохранили событие; после реального окна получен 200 и одна запись');
    for (const line of journal) console.log(line);
  } finally { await browser.close(); }
});
