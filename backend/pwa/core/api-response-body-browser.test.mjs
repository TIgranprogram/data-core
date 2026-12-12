import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const app = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser() }); });
after(async () => { await browser?.close(); });

async function fixture(t) {
  const pending = new Map(), calls = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/app/') { res.setHeader('content-type', 'text/html'); return res.end('<meta charset="utf-8">'); }
    if (/^\/app\/core\/[\w-]+\.js$/.test(path)) {
      res.setHeader('content-type', 'text/javascript');
      try { return res.end(await readFile(new URL(path.slice(5), app))); }
      catch { res.statusCode = 404; return res.end(); }
    }
    if (!path.startsWith('/api/')) { res.statusCode = 404; return res.end(); }
    calls.push([path, req.method]);
    req.resume();
    if (path === '/api/renew-test') {
      res.statusCode = req.headers.authorization === 'Bearer refreshed' ? 200 : 401;
      return res.end('{"ok":true}');
    }
    if (path === '/api/stale' || path === '/api/slow-error') res.statusCode = 409;
    if (path === '/api/download') {
      res.setHeader('content-type', 'application/pdf');
      res.setHeader('content-disposition', "attachment; filename*=UTF-8''test%20report.pdf");
    } else res.setHeader('content-type', 'application/json');
    if (path === '/api/stale') return res.end('{"message":"Запись изменилась","code":"STALE"}');
    res.flushHeaders();
    pending.set(path, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({ serviceWorkers: 'block' });
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin + '/app/');
  await page.clock.install();
  await page.evaluate(async () => {
    const client = await import('/app/core/api.js');
    const diagnostics = { authLost: 0, failed: 0, changes: 0 };
    client.events.onAuthLost = () => { diagnostics.authLost++; client.session.clear(); };
    client.events.onFail = () => diagnostics.failed++;
    document.addEventListener('dc:changed', () => diagnostics.changes++);
    window.fixture = { ...client, diagnostics };
    window.report = promise => promise.catch(e => ({ name: e.name, status: e.status, timeout: e.timeout || false,
      unknown: e.writeOutcomeUnknown || false, session: e.sessionCancelled || false, stale: e.stale || false }));
  });
  const start = async (path, { apiPath = path, client = 'api', cancel = false, ...options } = {}, label = 'result') => {
    const res = page.waitForResponse(r => r.url() === origin + '/api/' + path);
    await page.evaluate(({ apiPath, client, cancel, options, label }) => {
      if (cancel) options.signal = window.controller.signal;
      window[label] = window.report(window.fixture[client]('/' + apiPath, options));
    }, { apiPath, client, cancel, options, label });
    return res;
  };
  return { page, pending, calls, start };
}

test('PATCH после 200 теряет тело и завершается без повторной записи или объявления успеха', async t => {
  const { page, pending, calls, start } = await fixture(t);
  assert.equal((await start('save', { method: 'PATCH', body: { qty: 3 } })).status(), 200);
  await page.clock.fastForward(21000);
  const result = await page.evaluate(() => Promise.race([window.result, Promise.resolve().then(() => new Promise(resolve => setTimeout(() => resolve('pending'), 80)))]));
  assert.deepEqual(result, { name: 'Error', status: 0, timeout: true, unknown: true, session: false, stale: false });
  pending.get('/api/save').end('{"qty":3}');
  await page.clock.fastForward(190000);
  assert.deepEqual(calls, [['/api/save', 'PATCH']]);
  assert.equal(await page.evaluate(() => fixture.diagnostics.changes), 0);
});

test('обрыв успешного тела не запускает повтор, обычный 409 сохраняет статус и конфликт', async t => {
  const { page, pending, calls, start } = await fixture(t);
  await start('save', { method: 'PATCH', body: { qty: 3 } });
  pending.get('/api/save').destroy();
  const result = await page.evaluate(() => window.result);
  assert.equal(result.unknown, true);
  assert.equal(result.timeout, false);
  await page.clock.fastForward(190000);
  assert.deepEqual(calls, [['/api/save', 'PATCH']]);
  const ordinary = await page.evaluate(() => report(fixture.api('/stale', { method: 'PATCH' })));
  assert.equal(ordinary.status, 409);
  assert.equal(ordinary.stale, true);
  assert.equal(ordinary.unknown, false);
  await start('slow-error', { method: 'PATCH', timeout: 2000 });
  await page.clock.fastForward(3000);
  const slow = await page.evaluate(() => window.result);
  assert.equal(slow.timeout, true);
  assert.equal(slow.unknown, false);
  assert.equal(calls.filter(([path]) => path === '/api/slow-error').length, 1);
});

test('некорректная квитанция 200 также оставляет запись неподтверждённой', async t => {
  const { page, pending, calls, start } = await fixture(t);
  await start('save', { method: 'PATCH' });
  pending.get('/api/save').end('{"qty":');
  const result = await page.evaluate(() => window.result);
  assert.equal(result.unknown, true);
  assert.equal(result.timeout, false);
  assert.deepEqual(calls, [['/api/save', 'PATCH']]);
  assert.equal(await page.evaluate(() => fixture.diagnostics.changes), 0);
});

test('отмена одного читающего не отменяет другой срок; смена сеанса отличается от отмены и таймаута', async t => {
  const { page, pending, calls, start } = await fixture(t);
  await page.evaluate(() => { window.controller = new AbortController(); });
  await start('one', { cancel: true, timeout: 4000 }, 'manual');
  await start('one', { timeout: 8000 }, 'other');
  await page.evaluate(() => controller.abort());
  const manual = await page.evaluate(() => window.manual);
  assert.equal(manual.name, 'AbortError');
  assert.equal(manual.timeout, false);
  assert.equal(manual.session, false);
  pending.get('/api/one').end('{"ok":true}');
  assert.deepEqual(await page.evaluate(() => window.other), { ok: true });
  await start('one', { method: 'PATCH' });
  await page.evaluate(() => fixture.session.clear());
  const switched = await page.evaluate(() => window.result);
  assert.equal(switched.session, true);
  assert.equal(switched.timeout, false);
  assert.equal(switched.unknown, false);
  assert.equal(await page.evaluate(() => fixture.diagnostics.failed), 0);
  assert.deepEqual(calls, [['/api/one', 'GET'], ['/api/one', 'GET'], ['/api/one', 'PATCH']]);
});

test('таймаут тела обновления сеанса не снимает вход и не повторяет исходный запрос', async t => {
  const { page, pending, calls, start } = await fixture(t);
  await page.evaluate(() => { fixture.session.access = 'synthetic'; fixture.session.refresh = 'refresh'; });
  await start('auth/refresh', { apiPath: 'renew-test' });
  await page.clock.fastForward(21000);
  const failed = await page.evaluate(() => window.result);
  assert.equal(failed.timeout, true);
  assert.equal(failed.unknown, false);
  assert.deepEqual(await page.evaluate(() => [fixture.session.access, fixture.diagnostics.authLost]), ['synthetic', 0]);
  assert.deepEqual(calls, [['/api/renew-test', 'GET'], ['/api/auth/refresh', 'POST']]);
  await start('auth/refresh', { apiPath: 'renew-test' });
  pending.get('/api/auth/refresh').end('{"access":"refreshed"}');
  assert.deepEqual(await page.evaluate(() => window.result), { ok: true });
});

test('файл ждёт тело по своему сроку, статусный вызов завершается на заголовках', async t => {
  const { page, pending, start } = await fixture(t);
  await start('download', { client: 'apiBlob', timeout: 3000 });
  await page.clock.fastForward(4000);
  assert.equal((await page.evaluate(() => window.result)).timeout, true);
  await start('download', { client: 'apiBlob', timeout: 8000 });
  await page.clock.fastForward(4000);
  pending.get('/api/download').end('%PDF');
  const file = await page.evaluate(async () => {
    const { blob, name, headers } = await window.result;
    return [await blob.text(), name, headers.get('content-type')];
  });
  assert.deepEqual(file, ['%PDF', 'test report.pdf', 'application/pdf']);
  await start('quiet', { client: 'apiQuiet' });
  assert.equal(await page.evaluate(() => window.result), 200);
  assert.equal(pending.get('/api/quiet').writableEnded, false);
});
