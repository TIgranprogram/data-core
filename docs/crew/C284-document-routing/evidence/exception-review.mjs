import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';
import { createPult } from '../../../../pult/server.mjs';
import { analyze } from '../../../../tools/document-intake/analysis.mjs';
import { sendDiagnostics } from '../../../../tools/document-intake/diagnostics.mjs';
import { openRoot, IntakeError } from '../../../../tools/document-intake/store.mjs';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
await withTestApp(async (origin, db, credentials) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'datacore-c284-exceptions-'));
  const input = path.join(tmp, 'inbox');
  const pult = createPult({ root: repo, stateDir: path.join(tmp, 'settings'), machine: {},
    statusFn: async () => ({ gateFiles: [], branch: 'учебный контур', docker: false }),
    documentIntake: { secureSession: null, pickFolder: async () => input } });
  let browser;
  try {
    const pultOrigin = 'http://127.0.0.1:' + await pult.listen(0);
    const apiBase = origin + '/api';
    process.env.KPPDF_PUBLIC_ORIGIN = origin;
    const login = { username: credentials.TEST_ADMIN_USERNAME, password: credentials.TEST_ADMIN_PASSWORD };
    const local = async (action, body) => {
      const res = await fetch(pultOrigin + '/api/document-intake/' + action, { method: body ? 'POST' : 'GET',
        headers: { 'X-Pult-Token': pult.token, Origin: pultOrigin, 'Content-Type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }) });
      assert.ok(res.ok, action + ' ' + res.status); return res.json();
    };
    const post = async (action, body) => local(action, { ...body, revision: (await local('status')).revision });
    await post('settings', { apiBase, modelBase: 'http://127.0.0.1:1235/v1', model: 'учебная' });
    await post('folder', {}); await post('login', login);
    const auth = await fetch(apiBase + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(login) });
    assert.equal(auth.status, 200);
    const { access } = await auth.json();
    const headers = { Authorization: 'Bearer ' + access };
    const me = await (await fetch(apiBase + '/auth/me', { headers })).json();
    const store = await openRoot(input, { create: false });
    await writeFile(path.join(store.folders.inbox, 'Учебный оригинал.pdf'), '%PDF-1.4\nTraining\n%%EOF');
    const paused = await analyze({ root: input, apiBase, token: access, model: 'учебная' }, {
      stableMs: 0, extract: async () => ['Учебная страница для проверки оператора.'],
      propose: async () => { throw new IntakeError('MODEL_UNAVAILABLE', 'Внутреннее описание для теста'); },
    });
    assert.equal(paused.stopped.code, 'MODEL_UNAVAILABLE');
    assert.equal((await sendDiagnostics({ root: input, apiBase, owner: me.id, token: async () => access })).sent, 1);

    browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    await context.route(origin + '/admin/**', async route => {
      const name = new URL(route.request().url()).pathname.slice('/admin/'.length) || 'index.html';
      assert.match(name, /^[\w.-]+$/);
      const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(name)];
      await route.fulfill({ contentType: mime, body: await readFile(path.join(repo, 'backend/admin', name)) });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin + '/app/');
    await page.locator('input[name=username]').fill(login.username); await page.locator('input[name=password]').fill(login.password);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.locator('.login-card').waitFor({ state: 'hidden' });
    await page.evaluate(async () => (await import('/app/core/errors.js')).reportError(new TypeError('Учебный сбой экрана'), { kind: 'unhandled' }));
    await page.waitForFunction(async () => {
      const { api } = await import('/app/core/api.js');
      return (await api('/client-errors/exceptions?status=open')).items.some(i => i.source === 'web');
    });
    await page.goto(origin + '/admin/');
    if (await page.locator('#login-view').isVisible()) {
      await page.locator('#login-username').fill(login.username); await page.locator('#login-password').fill(login.password);
      await page.getByRole('button', { name: 'Войти', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Разбор', exact: false }).first().click();
    await page.getByRole('button', { name: 'Сбои обработки' }).click();
    const panel = page.locator('#exceptions-root');
    await panel.getByRole('link', { name: 'Открыть поступление в Пульте' }).waitFor();
    assert.equal(await panel.locator('.exception-list section').count(), 2);
    await panel.getByLabel('Источник').selectOption('model');
    const card = panel.locator('.exception-list section');
    await card.getByRole('link').waitFor();
    assert.equal(await card.count(), 1);
    const link = card.getByRole('link');
    const destination = new URL(await link.getAttribute('href'));
    assert.equal(destination.origin, 'http://127.0.0.1:47811');
    await panel.getByText('Адрес локального Пульта').click();
    const customPort = panel.getByLabel('Порт Пульта');
    await customPort.fill(new URL(pultOrigin).port); await customPort.press('Tab');
    assert.equal(new URL(await link.getAttribute('href')).origin, pultOrigin);
    await panel.getByText('Адрес локального Пульта').click();
    const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
    await popup.getByText('Открыто поступление из журнала разбора.').waitFor({ timeout: 15000 });
    await popup.getByText('Учебный оригинал.pdf', { exact: true }).first().waitFor();
    const wrong = new URL(pultOrigin + '/' + destination.hash);
    const parts = new URLSearchParams(wrong.hash.split('?')[1]);
    parts.set('target', 'http://127.0.0.1:3002/api');
    await popup.goto('about:blank');
    await popup.goto(pultOrigin + '/#document-intake?' + parts);
    await popup.getByText(/Поступление недоступно в выбранной/).waitFor();
    assert.equal(await popup.getByText('Учебный оригинал.pdf', { exact: true }).count(), 0);
    await popup.close();
    await card.locator('summary').click();
    await card.getByLabel('Что исправлено').selectOption('model_restored');
    await card.getByLabel('Следующий шаг').selectOption('retry_original');
    for (const [width, colorScheme] of [[1440,'light'],[1024,'dark']]) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme });
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: fileURLToPath(new URL('./exceptions-' + colorScheme + '.png', import.meta.url)) });
    }
    await card.getByRole('button', { name: 'Сохранить решение' }).click();
    await panel.getByText(/Решение сохранено/).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Разбор', exact: false }).first().click();
    await page.getByRole('button', { name: 'Сбои обработки' }).click();
    await panel.getByLabel('Состояние').selectOption('resolved');
    await panel.getByText(/Модель снова доступна.*Повторить обработку оригинала/).waitFor();
    const found = await (await fetch(apiBase + '/client-errors/exceptions?status=resolved', { headers })).json();
    assert.equal(found.items.length, 1); assert.equal(found.items[0].decision.expectedResult, 'retry_original');
    assert.equal(await db.collection('clienterrors').countDocuments({ eventId: found.items[0].eventId }), 1);
    console.log('PASS: ошибки сайта и модели, переход к принадлежащему оператору материалу, отказ другого контура, запись решения и повторное открытие.');
  } finally {
    await browser?.close(); await pult.close();
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
});
