import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://module-work.test';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const empty = { id: 'without-work', name: 'Модуль без работ', article: 'УЧ-М2', workTypes: [] };
const filled = { id: 'with-work', name: 'Модуль с работами', article: 'УЧ-М1', workTypes: [
  { sortOrder: 2, workTypeId: { name: 'Сварка', days: 5, hourlyRate: 999911 }, estimatedHours: 1.5 },
  { sortOrder: 1, workTypeId: { name: 'Покраска', days: 7 }, estimatedHours: 0, days: 1 },
  { sortOrder: 3, workTypeId: null },
] };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

for (const { theme, role, width } of [
  { theme: 'light', role: 'manager', width: 1440 },
  { theme: 'dark', role: 'director', width: 1024 },
]) test('C142: виды работ и нормы в карточке модуля · ' + theme, async t => {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  const user = { id: 'c142-view-' + role, role, displayName: 'Тест карточки модуля', sections: ['modules', 'products'], canMoney: false };
  const calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/app/')) {
      const file = url.pathname.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    calls.push({ method: request.method(), path: url.pathname });
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: user });
    if (url.pathname === '/api/modules') return route.fulfill({ json: [filled, empty] });
    const module = [filled, empty].find(row => url.pathname === '/api/modules/' + row.id);
    return route.fulfill({ json: module ?? { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#modules?open=with-work');
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const card = page.locator('.drawer');
  await card.getByText('Виды работ', { exact: true }).click();
  const table = card.locator('details').filter({ hasText: /^Виды работ/ }).getByRole('table');
  await table.getByText('Покраска', { exact: true }).waitFor();
  const rows = await table.locator('tbody tr').evaluateAll(entries => entries.map(row =>
    [...row.cells].map(cell => cell.textContent.trim())));
  assert.deepEqual(rows, [
    ['Покраска', '0', '1'],
    ['Сварка', '1,5', '5'],
    ['Вид работы недоступен', '—', '—'],
  ]);
  assert.doesNotMatch(await card.innerText(), /999911/);
  const evidence = process.env.C142_MODULE_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, 'module-work-' + theme + '.png'), animations: 'disabled' });
  }
  await page.goto(origin + '/app/#modules?open=without-work');
  await card.getByText('Модуль без работ', { exact: false }).first().waitFor();
  assert.equal(await card.getByText('Виды работ', { exact: true }).count(), 0);
  assert.equal(calls.filter(call => call.path === '/api/modules/with-work').length, 1);
  assert.ok(calls.every(call => call.method === 'GET'));
  assert.deepEqual(errors, []);
});
