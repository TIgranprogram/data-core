import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Доска снабжения: исторический MAX, новая прямая приёмка и обычный счёт', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(10000);
  const origin = 'http://max-supply.test', user = { id: 'operator', role: 'manager', sections: ['requests'], canMoney: true };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user)); localStorage.setItem('dca_access', 'test'); localStorage.setItem('dca_refresh', 'test');
  }, user);
  const invoices = new Map();
  for (const [id, stage] of [['old','received_direct'],['new','awaiting_receipt'],['local',null]]) {
    const maxConfirmation = stage ? { invoiceId: id, stage, ...(id === 'old' ? { receivedDate: '2026-11-30' } : {}) } : undefined;
    invoices.set(id, { id, no: id, status: 'issued', version: 1, maxConfirmation, paymentState: 'unpaid', balanceDue: 100,
      supplierName: 'Учебный поставщик', amount: 100, requests: [{ id: id + '-line', title: 'Болты ' + id,
        qty: 1, priceHint: 100, invoiceId: id, invoiceNo: id, status: 'ordered', supplierName: 'Учебный поставщик',
        salesOrderId: 'order-fixture', orderLabel: 'Заказ 305', maxConfirmation }] });
  }
  const writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const name = path.slice(5) || 'index.html';
      const contentType = name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'application/javascript' : name.endsWith('.html') ? 'text/html' : 'application/octet-stream';
      try { return route.fulfill({ contentType, body: await readFile(new URL('../' + name, import.meta.url)) }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/requests') {
      const rows = [...invoices.values()].flatMap(inv => inv.requests);
      const items = rows.filter(r => (r.status === 'received' || r.invoiceId === 'old' ? 'received' : r.invoiceId === 'new' ? 'paid' : 'ordered') === url.searchParams.get('status'));
      return route.fulfill({ json: { items, total: items.length, page: 1, limit: 30 } });
    }
    if (path.startsWith('/api/supply/invoices/')) {
      const [, , , , id, action] = path.split('/');
      const inv = invoices.get(id);
      if (req.method() !== 'GET') {
        writes.push({ path, body: req.postDataJSON() });
        if (action === 'receive') Object.assign(inv.requests[0], { status: 'received', receivedTo: 'direct' });
      }
      return route.fulfill({ json: inv });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#requests');
  const column = key => page.locator('.board section[data-key="' + key + '"]');
  const button = (root, text) => root.getByRole('button', { name: text, exact: true });
  try { await column('received').getByText(/Получено без склада · MAX/).first().waitFor(); }
  catch (error) { throw new Error([error.message, ...errors, await page.locator('body').innerText()].join('\n')); }
  await column('paid').getByText(/Оплачено в MAX · ждём получения/).first().waitFor();
  assert.equal(await button(column('paid'), 'Добавить оплату').count(), 0);
  await button(column('ordered'), 'Добавить оплату').waitFor();
  await button(column('received'), 'Открыть счёт').click();
  const old = page.locator('[data-invoice-workspace="old"]');
  await old.getByText('Историческое получение без склада · 30.11.2026').waitFor();
  assert.equal(await button(old, 'Принять на склад').count(), 0);
  assert.equal(await button(old, 'Новая позиция').count(), 0);
  assert.equal(await old.getByText(/Добавить позицию из заявок/).count(), 0);
  if (process.env.C287_EVIDENCE) await page.screenshot({ path: join(process.env.C287_EVIDENCE, 'max-historical.png') });
  await page.goto(origin + '/app/#requests');
  await button(column('paid'), 'Принять').click();
  const current = page.locator('[data-invoice-workspace="new"]');
  await current.getByText('Оплачено в MAX · ждём получения').waitFor();
  assert.equal(await button(page, 'Добавить оплату').count(), 1); // обычный счёт на доске
  await button(current, 'Принять на объект').click();
  await button(page.getByRole('dialog'), 'Подтвердить поставку').click();
  await current.getByText('На объекте', { exact: true }).waitFor();
  assert.equal(await button(current, 'Принять на склад').count(), 0);
  assert.deepEqual(writes.map(w => w.path), ['/api/supply/invoices/new/receive']);
  assert.deepEqual(writes[0].body.requestIds, ['new-line']);
  assert.equal(writes[0].body.directOrderId, 'order-fixture');
  assert.deepEqual(errors, []);
});
