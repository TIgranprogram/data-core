import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://shipments106.invalid';
const root = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html' };
const line = { incomeId: 'frame', title: 'Рама', unit: 'шт', qty: 1 };
const items = [
  { id: 'mix', number: 'ОТ-03', date: '2027-01-01T00:00:00Z', docNo: 'Н-81', receiver: 'Север', who: { name: 'Мастер' },
    reason: 'По просьбе заказчика', qtyTotal: 3.5, lines: [line, { incomeId: 'pipe', title: 'Труба', unit: 'м', qty: 2.5, unfinishedWork: true }] },
  { id: 'second', number: 'ОТ-02', date: '2027-01-01T00:00:00Z', lines: [line], qtyTotal: 1 },
  { id: 'first', number: 'ОТ-01', date: '2026-01-31T00:00:00Z', lines: [line], qtyTotal: 1 },
];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, { theme = 'light', role = 'manager', stage = 'partly', legacyShipped = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 }, deviceScaleFactor: 1.25, timezoneId: 'America/New_York', serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const errors = [], writes = [], files = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const user = { id: 'actor', role, displayName: 'Менеджер', sections: ['salesorders'], canMoney: false };
  const order = { id: 'order', productionNo: '106-26', orderNo: 'Тест', customer: 'Север', stage: 'partly',
    lines: [{ id: 'frame', title: 'Рама', unit: 'шт', qty: 6, shipped: 3 }, { id: 'pipe', title: 'Труба', unit: 'м', qty: 4, shipped: 2.5 }] };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5) || 'index.html', root);
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) {
        return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
      }
      return route.fulfill({ status: 404 });
    }
    if (req.method() !== 'GET') writes.push([req.method(), path]);
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/production-orders/106-26') return route.fulfill({ json: { key: '106-26', productionNo: '106-26', stage: 'partly', orders: [order] } });
    if (path === '/api/salesorders/order/shipments') return route.fulfill({ json: {
      items: legacyShipped ? [] : items.filter(s => !writes.some(([, p]) => p === '/api/shipments/' + s.id)), stage, legacyShipped, shippable: 1,
      remaining: [{ incomeId: 'frame', shipped: 3, left: 3 }, { incomeId: 'pipe', shipped: 2.5, left: 1.5 }],
    } });
    if (path.endsWith('/pdf')) { files.push(path); return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' }); }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#salesorders?open=106-26&tab=ship');
  const block = page.locator('[data-sub="ship"]');
  await block.getByText(legacyShipped ? /Отгружено до учёта/ : /ОТ-03/).first().waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const shot = async name => {
    if (process.env.C366_SHIP_EVIDENCE) await page.screenshot({ path: join(process.env.C366_SHIP_EVIDENCE, theme + '-' + name + '.png'), animations: 'disabled' });
  };
  return { page, block, writes, files, shot };
}

for (const theme of ['light', 'dark', 'soft']) test('106 · одна смешанная отгрузка в одной группе, частичный остаток и предыдущий год · ' + theme, async t => {
  const { page, block, writes, files, shot } = await fixture(t, { theme });
  await block.evaluate(b => b.scrollIntoView({ block: 'start' }));
  await shot('list');
  const group = name => block.locator('summary').filter({ hasText: name }).locator('..');
  const january = group(/январь 2027/i);
  assert.equal(await january.count(), 1);
  assert.equal(await january.locator('summary').filter({ hasText: /ОТ-/ }).count(), 2);
  assert.equal(await group(/январь 2026/i).locator('summary').filter({ hasText: /ОТ-01/ }).count(), 1);
  const mixed = group(/Есть незавершённые работы/).locator('summary').filter({ hasText: 'ОТ-03' });
  assert.equal(await mixed.count(), 1);
  assert.equal(await block.locator('summary').filter({ hasText: /ОТ-03/ }).count(), 1);
  assert.equal(await group(/Без незавершённых работ/).locator('summary').filter({ hasText: /ОТ-/ }).count(), 2);
  assert.match(await mixed.innerText(), /01\.01\.2027/);
  assert.match(await mixed.innerText(), /Н-81/);
  assert.match(await mixed.innerText(), /Север/);
  assert.match(await mixed.innerText(), /1 шт.*2,5 м/);
  assert.doesNotMatch(await block.innerText(), /3,5 шт/);
  await mixed.press('Enter');
  const rows = block.getByRole('table', { name: 'Состав ОТ-03' }).locator('tbody tr');
  assert.equal(await rows.count(), 2);
  assert.doesNotMatch(await rows.first().innerText(), /до завершения/i);
  assert.match(await rows.last().innerText(), /до завершения изготовления/i);
  assert.match(await block.innerText(), /По просьбе заказчика/);
  assert.equal(await block.getByRole('button', { name: 'Отгрузить (1 готово)' }).count(), 1);
  await mixed.evaluate(s => s.scrollIntoView({ block: 'start' }));
  assert.equal(await rows.last().getByText(/До завершения изготовления/i).evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.equal(await block.evaluate(b => b.scrollWidth <= b.clientWidth + 1), true);
  await shot('expanded');
  await Promise.all([page.waitForEvent('download'), block.getByRole('button', { name: 'Накладная' }).click()]);
  assert.deepEqual(files, ['/api/shipments/mix/pdf']);
  assert.deepEqual(writes, []);
});

test('106 · отказ от отмены и одна подтверждённая отмена из «Ещё»', async t => {
  const { page, block, writes } = await fixture(t);
  const summary = block.locator('summary').filter({ hasText: 'ОТ-03' });
  if (await summary.count()) await summary.press('Enter');
  async function ask() {
    const menu = block.getByRole('button', { name: /Ещё/ });
    if (await menu.count()) { await menu.click(); await page.getByRole('menuitem', { name: 'Отменить' }).waitFor(); }
    await page.getByText('Отменить', { exact: true }).first().click();
    await page.getByText(/Остаток по позициям вернётся, этап заказа пересчитается/).waitFor();
  }
  await ask();
  await page.keyboard.press('Escape');
  assert.deepEqual(writes, []);
  await ask();
  await Promise.all([
    page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith('/shipments/mix')),
    page.getByRole('button', { name: 'Да, отменить' }).click(),
  ]);
  assert.deepEqual(writes, [['DELETE', '/api/shipments/mix']]);
});

for (const params of [{ role: 'worker' }, { stage: 'shipped' }, { stage: 'closed' }, { stage: 'cancelled' }, { legacyShipped: true }]) {
  test('106 · нельзя создавать отгрузку · ' + JSON.stringify(params), async t => {
    const { block, writes } = await fixture(t, params);
    assert.equal(await block.getByRole('button', { name: /^Отгрузить/ }).count(), 0);
    if (params.role) {
      await block.locator('summary').filter({ hasText: 'ОТ-03' }).press('Enter');
      assert.equal(await block.getByRole('button', { name: /Ещё|Отменить/ }).count(), 0);
      assert.equal(await block.getByRole('button', { name: 'Накладная' }).count(), 1);
    }
    assert.deepEqual(writes, []);
  });
}
