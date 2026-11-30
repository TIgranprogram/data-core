import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const assets = new URL('../', import.meta.url);
const origin = 'http://c287.test';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const docId = n => String(n).padStart(24, '0');
const document = (id, reason, number, supplier, order, source) => ({ id: docId(id), revision: 1, kind: 'invoice', reason, number, supplier, order, source, date: '2026-11-12' });

test('Снабжение: фильтры, массовый перенос с квитанцией, конфликт версии и просмотр решения', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const width = Number(process.env.C287_WIDTH) || 1440;
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(10000);
  const user = { id: 'teacher', role: 'manager', canMoney: true, sections: ['requests'], displayName: 'Менеджер' };
  await page.addInitScript(({ user, width }) => {
    localStorage.setItem('dc-theme', width <= 1024 ? 'dark' : 'light');
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic-c287'); localStorage.setItem('dca_refresh', 'synthetic-c287');
  }, { user, width });
  const rows = [
    document('1', 'duplicate', 'А-17', 'Учебный поставщик', 'Площадка', 'max'),
    document('2', 'duplicate', 'А-18', 'Учебный поставщик', 'Площадка', 'max'),
    document('3', 'duplicate', 'Б-71', 'Другой поставщик', 'Парк', 'pult'),
    document('4', 'identify', '', 'Другой поставщик', '', 'max'),
    document('5', 'payment', 'Г-54', 'Учебный поставщик', 'Площадка', 'max'),
  ];
  const writes = [], errors = [];
  rows[0].sourceGroups = ['sportstroyug', 'sportin-yug'];
  rows[1].sourceGroups = ['sportstroyug'];
  rows[4].sourceGroups = ['sportstroyug'];
  const groupFilters = [];
  page.on('pageerror', error => errors.push(error.message));
  let conflict = false, loseReceipt = false;
  const historyPages = [];
  const receipts = new Map();
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const name = path.slice(5) || 'index.html';
      try { return route.fulfill({ contentType: mime[extname(name)] || 'application/octet-stream', body: await readFile(new URL(name, assets)) }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/document-review/cases/' + docId('1') + '/history') {
      const page = Number(url.searchParams.get('page'));
      assert.equal(url.searchParams.get('limit'), '20');
      historyPages.push(page);
      if (historyPages.length === 1) return route.fulfill({ status: 500, json: { message: 'Повторите позже' } });
      const count = page === 1 ? 20 : 1;
      return route.fulfill({ json: { items: Array.from({ length: count }, (_, n) => ({
        revision: 23 - (page - 1) * 20 - n, changedAt: '2026-11-30T10:00:00Z', by: 'Менеджер стенда',
        previousReason: 'duplicate', reason: 'payment', note: 'Уточнение ' + (page === 2 ? 'архивное' : String(n)),
      })), total: 21, page, limit: 20 } });
    }
    if (path === '/api/supply/document-review/cases') {
      const group = url.searchParams.get('sourceGroup');
      if (group) groupFilters.push(group);
      const items = rows.filter(row => (!group || row.sourceGroups?.includes(group)) && ['reason','source','supplier','order'].every(key => !url.searchParams.get(key) ||
        row[key].includes(url.searchParams.get(key))));
      return route.fulfill({ json: { items, total: items.length, page: 1, limit: 30 } });
    }
    if (path === '/api/supply/document-review/route') {
      const data = request.postDataJSON(); writes.push(data);
      if (conflict) return route.fulfill({ status: 409, json: { message: 'Изменилась версия' } });
      if (!receipts.has(data.requestId)) {
        const items = data.items.map(change => {
          const row = rows.find(item => item.id === change.id);
          assert.equal(row.revision, change.revision);
          row.revision++; row.reason = data.reason; row.note = data.note;
          return { id: row.id, revision: row.revision, reason: row.reason };
        });
        receipts.set(data.requestId, { requestId: data.requestId, items });
      }
      if (loseReceipt) { loseReceipt = false; return route.fulfill({ json: {} }); }
      return route.fulfill({ json: receipts.get(data.requestId) });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  const shot = async name => {
    if (!process.env.C287_EVIDENCE) return;
    await mkdir(process.env.C287_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.C287_EVIDENCE, name + '-' + width + '.png'), animations: 'disabled' });
  };
  await page.goto(origin + '/app/#requests');
  await page.getByRole('link', { name: 'Разбор документов' }).click();
  const col = key => page.locator('.board section[data-key="' + key + '"]');
  const bar = page.getByRole('toolbar', { name: 'Выбранные документы' });
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  await col('duplicate').getByRole('checkbox').nth(2).waitFor();
  await col('identify').getByText(/карточка 00000004/).waitFor();
  assert.equal(await page.locator('.board .col').count(), 7);
  await shot('board');
  await col('duplicate').getByRole('checkbox').nth(2).check();
  await page.getByLabel('Источник', { exact: true }).selectOption('max');
  await page.getByLabel('Группа MAX', { exact: true }).selectOption('sportstroyug');
  await page.getByLabel('Поставщик', { exact: true }).fill('Учебный');
  await page.getByLabel('Заказ / объект', { exact: true }).fill('Площадка');
  await button('Применить').click();
  await col('duplicate').getByRole('checkbox').nth(1).waitFor();
  assert.equal(await col('duplicate').getByRole('checkbox').count(), 2);
  assert.ok(groupFilters.includes('sportstroyug'));
  await col('duplicate').getByText(/СПОРТСТРОЙЮГ, СПОРТИН-ЮГ/).waitFor();
  assert.equal(await bar.count(), 0);
  await col('duplicate').getByRole('button', { name: 'Выбрать все' }).click();
  await bar.getByRole('button', { name: 'Перенести в колонку' }).click();
  await dialog.getByLabel('Куда перенести').selectOption('payment');
  await dialog.getByLabel('Почему переносите документы?', { exact: true }).fill('Проверить подтверждение оплаты.');
  await shot('preview');
  await dialog.getByRole('button', { name: 'Отмена' }).click();
  assert.equal(writes.length, 0);
  await bar.getByRole('button', { name: 'Перенести в колонку' }).click();
  await dialog.getByLabel('Куда перенести').selectOption('payment');
  await dialog.getByLabel('Почему переносите документы?', { exact: true }).fill('Проверить подтверждение оплаты.');
  loseReceipt = true;
  await dialog.getByRole('button', { name: 'Подтвердить перенос' }).evaluate(button => {
    button.click();
    button.click();
  });
  await page.getByText(/Сервер не подтвердил перенос/).first().waitFor();
  await bar.getByRole('button', { name: 'Перенести в колонку' }).click();
  assert.equal(await dialog.getByLabel('Куда перенести').inputValue(), 'payment');
  await dialog.getByRole('button', { name: 'Подтвердить перенос' }).click();
  await col('payment').getByRole('checkbox').nth(2).waitFor();
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].items.map(item => item.id), [docId('1'),docId('2')]);
  assert.equal(rows[2].reason, 'duplicate');
  await col('payment').getByText('Счёт № А-17', { exact: false }).first().click();
  await dialog.getByText(/Последнее решение: Проверить подтверждение оплаты/).waitFor();
  assert.deepEqual(historyPages, []);
  const original = dialog.getByRole('link', { name: 'Найти оригинал в моём Пульте' });
  const originalUrl = new URL(await original.getAttribute('href'));
  assert.equal(originalUrl.origin, 'http://127.0.0.1:47811');
  assert.equal(originalUrl.hash.split('?')[0], '#document-intake');
  const originalQuery = new URLSearchParams(originalUrl.hash.split('?')[1]);
  assert.deepEqual(Object.fromEntries(originalQuery), {reviewCase: docId('1'), target: origin + '/api'});
  assert.equal(await original.getAttribute('rel'), 'noopener noreferrer');
  await dialog.getByRole('button', { name: 'История решений' }).click();
  await dialog.getByRole('button', { name: 'Повторить загрузку истории' }).click();
  await dialog.getByText('Показано решений: 20 из 21').waitFor();
  await dialog.getByRole('button', { name: 'Ещё решения' }).click();
  await dialog.getByText('Уточнение архивное').waitFor();
  assert.deepEqual(historyPages, [1, 1, 2]);
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  conflict = true;
  await col('payment').getByRole('checkbox').first().check();
  await bar.getByRole('button', { name: 'Перенести в колонку' }).click();
  await dialog.getByLabel('Куда перенести').selectOption('receipt');
  await dialog.getByLabel('Почему переносите документы?', { exact: true }).fill('Сверить поставку.');
  await dialog.getByRole('button', { name: 'Подтвердить перенос' }).click();
  await page.getByText(/Документы изменились/).first().waitFor();
  await col('payment').getByRole('checkbox').nth(2).waitFor();
  assert.equal(await bar.count(), 0);
  assert.deepEqual(errors, []);
});
