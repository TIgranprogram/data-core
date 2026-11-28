import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://partners-local.test';
const app = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const supplier = { id: 'supplier-fixture', kind: 'supplier', name: 'Учебный поставщик', inn: '0000000007' };
const other = { id: 'other-fixture', kind: 'supplier', name: 'Другой поставщик', inn: '0000000008' };
const nameConflict = '«Другой поставщик» уже есть в контрагентах — откройте его';

test('дубль ИНН при создании ведёт к поиску существующей карточки', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  const entries = [supplier, other];
  const errors = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const user = { id: 'manager-fixture', role: 'manager', sections: ['partners'] };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  await page.route('**/*', async route => {
    const { origin: host, pathname, searchParams } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname.startsWith('/app/')) {
      const asset = new URL(pathname.slice(5) || 'index.html', app);
      try {
        return await route.fulfill({ body: await readFile(asset), contentType: mime[extname(asset.pathname)] || 'application/octet-stream' });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (pathname === '/api/auth/me') return route.fulfill({ json: user });
    if (pathname === '/api/client-errors') return route.fulfill({ status: 204 });
    if (pathname === '/api/partners') {
      if (route.request().method() === 'POST') {
        const { name, inn } = route.request().postDataJSON();
        if (name === other.name) return route.fulfill({ status: 409, json: { message: nameConflict } });
        if (inn.replace(/\s/g, '') === supplier.inn) {
          const message = `ИНН ${supplier.inn} уже у «${supplier.name}» — объедините их кнопкой «Объединить»`;
          return route.fulfill({ status: 409, json: { message } });
        }
        const row = { id: 'created-fixture', kind: 'supplier', name, inn };
        entries.push(row);
        return route.fulfill({ status: 201, json: row });
      }
      const query = searchParams.get('search');
      const items = query ? entries.filter(row => row.inn === query) : entries;
      return route.fulfill({ json: { items, total: items.length, page: 1, limit: 25, counts: {} } });
    }
    const row = entries.find(entry => pathname === `/api/partners/${entry.id}`);
    if (row) return route.fulfill({ json: row });
    return route.fulfill({ json: { items: [], total: 0 } });
  });

  await page.goto(`${origin}/app/#partners?type=supplier&new=1`);
  const name = page.locator('input[name="name"]');
  const inn = page.locator('input[name="inn"]');
  const create = page.getByRole('button', { name: 'Создать', exact: true });
  await name.fill('Новый учебный поставщик');
  await inn.fill(`${supplier.inn.slice(0, 3)} ${supplier.inn.slice(3)}`);
  await create.click();
  const error = page.locator('.form-error');
  await error.filter({ hasText: /Вернитесь к списку «Контрагенты» и найдите эту карточку по ИНН/ }).waitFor();
  const conflict = await error.innerText();
  assert.ok(conflict.includes(supplier.name));
  assert.equal(conflict.includes('Объединить'), false);
  assert.equal(await name.inputValue(), 'Новый учебный поставщик');

  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Да, отменить', exact: true }).click();
  await name.waitFor({ state: 'detached' });
  const search = page.getByPlaceholder('Поиск: название, ИНН, почта, телефон…');
  await search.fill(supplier.inn);
  await page.getByRole('cell', { name: other.name, exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('cell', { name: supplier.name, exact: true }).click();
  await page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('open') === supplier.id);
  await page.locator('.drawer-head h2').filter({ hasText: supplier.name }).waitFor();

  await page.goto(`${origin}/app/#partners?type=supplier&new=1`);
  await name.fill(other.name);
  await inn.fill(supplier.inn);
  await create.click();
  await error.filter({ hasText: nameConflict }).waitFor();
  assert.equal(await error.innerText(), `Не сохранено: ${nameConflict}`);
  await name.fill('Новый учебный поставщик');
  await inn.fill('0000000009');
  await create.click();
  await page.waitForURL(url => new URLSearchParams(url.hash.split('?')[1]).get('open') === 'created-fixture');
  assert.deepEqual(errors, []);
});
