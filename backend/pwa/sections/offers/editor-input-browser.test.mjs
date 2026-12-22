import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

test('C366 · смена бланка не стирает незавершённое число. Очистка передаёт null', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 }, deviceScaleFactor: 1.25, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const companyId = '1'.repeat(24), blank = 'a'.repeat(24);
  const offer = { number: 'КП-1', companyId, companyName: 'Клён', date: '2026-01-01', customer: 'Учебный', status: 'draft',
    prepaymentPercent: 50, layout: { tableWidthMm: 170 }, items: [{ productName: 'Стол', quantity: 1, unitPrice: 10 }] };
  const writes = [], errors = [];
  let pdf;
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const req = route.request(), { origin, pathname: path } = new URL(req.url());
    if (origin !== 'http://offers.test') return route.abort();
    if (req.method() !== 'GET') writes.push([req.method(), path, req.postDataJSON()]);
    if (path === '/api/offers/demo') return route.fulfill({ json: offer });
    if (path === '/api/offers/backgrounds') return route.fulfill({ json: { items: [{ companyId, name: 'Фирма', page: 1, id: blank }] } });
    if (path === '/api/offers/demo/pdf' || path === '/api/offers/demo/preview') return route.fulfill({ contentType: 'application/pdf', body: pdf });
    if (path.startsWith('/api/')) return route.fulfill({ json: { items: [], total: 0 } });
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><main>КП</main>' });
    if (!/^\/app\/[a-zA-Z0-9_./-]+\.(m?js|css)$/.test(path)) return route.abort();
    return route.fulfill({ contentType: path.endsWith('js') ? 'application/javascript' : 'text/css',
      body: await readFile(new URL('../../' + path.slice(5), import.meta.url)) });
  });
  await page.goto('http://offers.test/app/');
  pdf = await page.pdf({ format: 'A4' });
  await page.evaluate(async () => {
    const { session } = await import('./core/api.js');
    session.user = { role: 'manager', canMoney: true };
    const { openOfferEditor } = await import('./sections/offers/editor.js');
    await openOfferEditor('demo');
  });
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const side = page.locator('.bk-side'), save = button('Сохранить');
  async function incomplete(label) {
    const input = side.getByLabel(label, { exact: true });
    await input.press('Control+a');
    await input.pressSequentially('5e');
    assert.equal(await input.evaluate(el => el.validity.badInput), true);
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    await side.getByRole('alert').waitFor();
    await button('Поля КП').click();
    assert.equal(await input.evaluate(el => document.activeElement === el), true);
    assert.equal(await save.isDisabled(), true);
    return input;
  }
  await button('Условия').click();
  const prepayment = await incomplete('Предоплата, %');
  await prepayment.fill('50');
  assert.equal(await prepayment.getAttribute('aria-invalid'), null);
  await page.locator('.bk-toc-i').filter({ hasText: 'Стол' }).click();
  const price = await incomplete('Цена за единицу, ₽');
  await price.fill('10');
  await page.locator('.bk-toc-i').filter({ hasText: 'Таблица и итог' }).click();
  await side.getByText('Точная ширина').click();
  const width = await incomplete('Ширина таблицы, мм');
  await width.fill('170');
  await button('Условия').click();
  await prepayment.fill('');
  await button('Поля КП').click();
  await side.getByLabel('Бланк первой страницы', { exact: true }).selectOption(blank);
  await page.waitForFunction(() => document.querySelector('.bk-stat').textContent.includes('несохранённые'));
  assert.equal(await save.isEnabled(), true);
  assert.deepEqual(writes.at(-1), ['POST', '/api/offers/demo/preview', { prepaymentPercent: null, bg1Id: blank, expectedUpdatedAt: null }]);
  assert.ok(writes.every(([method, path]) => method === 'POST' && path === '/api/offers/demo/preview'));
  assert.deepEqual(errors, []);
});
