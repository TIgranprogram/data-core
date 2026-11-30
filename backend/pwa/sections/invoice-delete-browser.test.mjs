import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Меню счёта: отмена, подтверждение и блокировка оплаченного счёта', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(6000);
  const origin = 'http://localhost:4285';
  const shell = (await readFile(new URL('../index.html', import.meta.url), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<body\b[^>]*>[\s\S]*?<\/body>/i, '<body></body>');
  const invoice = { id: 'fixture', status: 'issued', supplierName: 'Учебный поставщик', requests: [], amount: 100 };
  let deletes = 0;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body: shell });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL('../' + url.pathname.slice(5), import.meta.url);
      return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript', body: await readFile(file) });
    }
    if (url.pathname === '/api/supply/invoices/fixture') {
      if (route.request().method() === 'DELETE') deletes++;
      return route.fulfill({ json: invoice });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/');
  await page.evaluate(() => {
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_user', JSON.stringify({ id: '1', role: 'manager' }));
  });
  const open = () => page.evaluate(async () => {
    const { openCard } = await import('/app/ui/kit/card.js');
    const { invoiceCard } = await import('/app/sections/invoice-workspace.js');
    openCard(invoiceCard, { id: 'fixture' }, { close() {}, changed() { document.body.dataset.changed = 'yes'; } });
  });
  const menu = () => page.getByRole('button', { name: 'Ещё действия' }).click();
  const remove = page.getByRole('menuitem', { name: 'Удалить счёт' });
  await open(); await menu();
  const evidence = process.env.C285_EVIDENCE;
  if (evidence) await page.screenshot({ path: evidence + '/invoice-menu.png' });
  await remove.click();
  if (evidence) await page.screenshot({ path: evidence + '/invoice-confirm.png' });
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  assert.equal(deletes, 0);
  await menu(); await remove.click();
  await page.getByRole('button', { name: 'Удалить счёт', exact: true }).click();
  await page.waitForFunction(() => document.body.dataset.changed === 'yes');
  assert.equal(deletes, 1);
  invoice.status = 'paid';
  await open(); await menu();
  assert.equal(await remove.count(), 0);
});
