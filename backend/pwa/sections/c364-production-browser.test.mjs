import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://c364.test';
const files = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const list = items => ({ items, page: 1, total: items.length });
const contracts = ['Навес', 'Ограда'].map((title, i) => ({
  id: 'contract-' + i, customer: 'Учебный парк', orderNo: 'Д-10' + i, productionNo: i ? '' : '23-26',
  companyName: 'Наша фирма', stage: 'new', lineCount: 1, amount: i ? 0 : 98765, contractDate: '2026-12-01',
  lines: [{ id: 'row-' + i, title, amount: i ? 0 : 98765, qty: 3, unit: 'шт', designState: i ? 'queue' : 'work' }],
}));

async function setup(t, theme, sections, canMoney) {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(15000);
  const errors = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    try {
      if (!t.passed) t.diagnostic(page.url() + '\n' + (await page.locator('body').innerText()).slice(-900));
    } finally { await browser.close(); }
    assert.deepEqual(errors, []);
  });
  const user = { id: 'actor', displayName: 'Учебный пользователь', role: 'manager', sections, canMoney };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'test');
    localStorage.setItem('dca_refresh', 'test');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)], body: await readFile(new URL(file, files)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    const ok = json => route.fulfill({ json });
    if (path === '/api/auth/me') return ok(user);
    if (path.startsWith('/api/production-orders')) {
      if (req.method() !== 'GET') errors.push(req.method() + path);
      reads.push(url);
      const summary = { key: '23-26', productionNo: '23-26', orderIds: ['contract-0'], orderNos: ['Д-100'],
        customers: ['Учебный парк'], stage: 'new', lineCount: 1 };
      if (path === '/api/production-orders') return ok(list([summary]));
      if (path === '/api/production-orders/23-26') return ok({ ...summary, orders: [contracts[0]] });
    }
    if (path.startsWith('/api/salesorders')) {
      if (req.method() !== 'GET') errors.push(req.method() + path);
      reads.push(url);
      if (path === '/api/salesorders') return ok(list(contracts.filter(o => o.orderNo.includes(url.searchParams.get('search') || ''))));
      const row = contracts.find(o => path === '/api/salesorders/' + o.id);
      if (row) return ok(row);
    }
    return ok(list([]));
  });
  await page.goto(origin + '/app/#customercontracts');
  await page.locator('.side-link').first().waitFor({ state: 'attached' });
  return { page, reads };
}

for (const theme of ['light', 'soft', 'dark']) test('C364 · договоры заказчиков · ' + theme, async t => {
  const canMoney = theme !== 'soft';
  const { page, reads } = await setup(t, theme, ['offers', 'salesorders', 'design', 'work', 'docs'], canMoney);
  const links = await page.locator('.side-link').evaluateAll(nodes => nodes.map(n => n.hash));
  assert.deepEqual(links.filter(k => ['#offers', '#customercontracts', '#salesorders', '#design', '#work'].includes(k)),
    ['#offers', '#customercontracts', '#salesorders', '#design', '#work']);
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const group = page.locator('.registry-group').filter({ hasText: 'Учебный парк' });
  await group.waitFor();
  const collapsed = group.locator('button[aria-expanded="false"]');
  if (await collapsed.count()) await collapsed.click();
  const row = i => page.locator('table.list > tbody > tr').filter({ hasText: 'Д-10' + i }).locator('.registry-toggle');
  await row(1).waitFor();
  assert.equal((await page.locator('table.list').first().innerText()).replace(/\s/g, '').includes('98765'), canMoney);
  const body = page.locator('.registry-body');
  for (const [i, title] of [[0, 'Навес'], [1, 'Ограда'], [0, 'Навес']]) {
    await row(i).press('Enter');
    await body.getByText(title, { exact: true }).waitFor();
    assert.equal(await body.count(), 1);
    const cells = body.locator('tbody tr').first().locator('td');
    assert.equal(await cells.count(), canMoney ? 3 : 2);
    if (canMoney) assert.match((await cells.last().innerText()).replace(/\s/g, ''), i ? /^0/ : /^98765/);
    assert.equal(await page.locator('aside.drawer:visible').count(), 0);
  }
  assert.equal(reads.filter(r => r.pathname === '/api/salesorders').length, 1);
  if (theme === 'light') {
    await page.route('**/api/salesorders/contract-1', r => r.fulfill({ status: 400, json: { message: 'Учебный отказ' } }), { times: 1 });
    await row(1).click();
    await body.getByRole('button', { name: 'Повторить' }).click();
    await body.getByText('Ограда', { exact: true }).waitFor();
    const search = page.getByPlaceholder('№ договора, заказчик, № заказа, предмет…');
    await search.fill('Д-999');
    await search.press('Enter');
    await row(1).waitFor({ state: 'detached' });
    assert.ok(reads.some(r => r.searchParams.get('search') === 'Д-999'));
    await search.fill('Д-100');
    await search.press('Enter');
    await row(0).click();
    await body.getByText('Навес', { exact: true }).waitFor();
    assert.equal(await row(1).count(), 0);
  }
  if (process.env.C364_EVIDENCE) {
    await mkdir(process.env.C364_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.C364_EVIDENCE, theme + '.png'), animations: 'disabled' });
  }
  await page.getByRole('button', { name: 'Открыть договор', exact: true }).click();
  await page.locator('aside.drawer:visible').getByText(/Д-100/).first().waitFor();
  await page.keyboard.press('Escape');
  await page.locator('aside.drawer:visible').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.matches('.registry-toggle'));
  assert.ok(await row(0).evaluate(el => el === document.activeElement));
  await row(0).press('Enter');
  await body.getByText('Навес', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Открыть договор', exact: true }).click();
  const drawer = page.locator('aside.drawer:visible');
  await drawer.getByTitle('Вернуться: Заказ № 23-26', { exact: true }).click();
  await page.waitForURL(url => {
    const [section, query] = url.hash.split('?');
    const params = new URLSearchParams(query);
    return params.get('open') === '23-26' && (params.get('of') || section.slice(1)) === 'salesorders';
  });
  await drawer.getByText('Навес', { exact: true }).first().waitFor();
  assert.ok(reads.some(r => r.pathname === '/api/production-orders/23-26'));
  assert.doesNotMatch(await drawer.innerText(), /Ограда/);
});

test('C364 · без доступа к заказам нет договора и запроса списка', async t => {
  const { page, reads } = await setup(t, 'light', ['products'], false);
  assert.equal(await page.locator('a.side-link[href="#customercontracts"]').count(), 0);
  assert.equal(reads.filter(r => r.pathname === '/api/salesorders').length, 0);
});
