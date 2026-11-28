import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://api-timeout.test';
const app = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  t.after(() => page.close());
  const calls = [];
  const counts = new Map();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/') return route.fulfill({ body: '<meta charset="utf-8">', contentType: 'text/html' });
    if (path.startsWith('/app/')) {
      return route.fulfill({ body: await readFile(new URL(path.slice(5), app)), contentType: 'text/javascript; charset=utf-8' });
    }
    calls.push(path);
    const attempt = (counts.get(path) || 0) + 1;
    counts.set(path, attempt);
    if (path === '/api/delayed') return;
    if (path === '/api/offline') return route.abort('failed');
    if (path === '/api/after-login' && attempt === 1) return route.fulfill({ status: 401 });
    if (path === '/api/auth/refresh') return route.fulfill({ json: { access: 'synthetic-refreshed' } });
    if (path === '/api/limit') return route.fulfill({ status: 429 });
    if (path === '/api/after-pause' && attempt === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async () => {
    const client = await import('/app/core/api.js');
    const { errText } = await import('/app/ui/kit/errors.js');
    client.session.access = 'synthetic';
    client.session.refresh = 'synthetic';
    const states = [];
    client.events.onNet = ok => states.push(ok);
    window.fixture = { ...client, errText, states };
  });
  return { page, calls };
}

test('просрочил ответ одного запроса, а состояние сети не становится offline', async t => {
  const { page } = await fixture(t);
  await page.clock.install();
  const pending = page.waitForRequest('**/api/delayed');
  await page.evaluate(() => {
    const { api, errText } = window.fixture;
    window.delayed = api('/delayed').catch(error => ({ timeout: error.timeout, message: errText(error) }));
  });
  await pending;
  await page.evaluate(() => window.fixture.api('/healthy'));
  await page.clock.fastForward(21000);
  const result = await page.evaluate(() => window.delayed);
  assert.equal(result.timeout, true);
  assert.match(result.message, /Сервер долго не отвечает/);
  assert.deepEqual(await page.evaluate(() => window.fixture.states), [true]);

  const offline = await page.evaluate(() => {
    const { apiQuiet, errText } = window.fixture;
    return apiQuiet('/offline', {}).catch(error => ({ status: error.status, message: errText(error) }));
  });
  assert.equal(offline.status, 0);
  assert.match(offline.message, /Нет связи/);
  await page.evaluate(() => window.fixture.api('/healthy'));
  assert.deepEqual(await page.evaluate(() => window.fixture.states), [true, false, true]);
});

test('401 обновляет вход, 429 возвращается клиенту, 503 повторяется', async t => {
  const { page, calls } = await fixture(t);
  const result = await page.evaluate(async () => {
    const { api, errText } = window.fixture;
    const afterLogin = await api('/after-login');
    const limited = await api('/limit').catch(error => ({ status: error.status, message: errText(error) }));
    const afterPause = await api('/after-pause');
    return { afterLogin, limited, afterPause, states: window.fixture.states };
  });
  assert.deepEqual(result.afterLogin, { ok: true });
  assert.equal(result.limited.status, 429);
  assert.match(result.limited.message, /Слишком много запросов/);
  assert.deepEqual(result.afterPause, { ok: true });
  assert.deepEqual(calls, [
    '/api/after-login', '/api/auth/refresh', '/api/after-login', '/api/limit', '/api/after-pause', '/api/after-pause',
  ]);
  assert.ok(result.states.every(Boolean));
});
