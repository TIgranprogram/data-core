import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Возврат из другой вкладки и запоздалый 401 сохраняют поля входа', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const origin = 'http://localhost:3102';
  const submitted = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/auth/login') submitted.push(route.request().postDataJSON());
      return route.fulfill({ status: 401, json: { message: 'Нет сессии' } });
    }
    if (process.env.C287_STAND === '1') return route.continue();
    const file = url.pathname.slice(5) || 'index.html';
    const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };
    try { return await route.fulfill({ contentType: mime[extname(file)], body: await readFile(new URL('../' + file, import.meta.url)) }); }
    catch { return route.fulfill({ status: 404 }); }
  });
  await page.addInitScript(() => localStorage.setItem('dca_last_user', 'admin'));
  await page.goto(origin + '/app/');
  const user = page.getByRole('textbox', { name: 'Логин' });
  const pass = page.locator('input[name=password]');
  await user.fill('stand-test');
  const tab = await page.context().newPage();
  await tab.bringToFront();
  await page.bringToFront();
  await pass.fill('временное-тестовое-значение');
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('focus'));
    const { api } = await import('/app/core/api.js');
    await api('/auth/me').catch(() => {});
  });
  assert.equal(await user.inputValue(), 'stand-test');
  assert.equal(await pass.inputValue(), 'временное-тестовое-значение');
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.getByText('Неверный логин или пароль', { exact:true }).waitFor();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].username, 'stand-test');
  assert.equal(submitted[0].password, await pass.inputValue());
});
