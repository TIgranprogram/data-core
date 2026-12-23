import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://invoices86.test';
const assets = new URL('../', import.meta.url);
const oid = value => String(value).padStart(24, '0');
const money = [
  { paymentState: 'partial', paidAmount: 400, balanceDue: 600 },
  { paymentState: 'unpaid', paidAmount: 0, balanceDue: 1000 },
  { paymentState: 'paid', status: 'paid', paidAmount: 1000, balanceDue: 0 },
  { paidAmount: null, balanceDue: null },
];
const invoices = Array.from({ length: 31 }, (_, i) => ({
  id: oid(100 + i), no: 'СМ-' + (100 + i), date: '2026-12-01', version: 1,
  supplierId: oid(i === 4 ? 411 : i < 4 || i === 30 ? 410 : 412),
  supplierName: i < 5 || i === 30 ? 'Механика' : 'Другой поставщик',
  payerName: i % 2 ? 'Вторая фирма' : 'Первая фирма',
  requestsCount: 1, currency: 'RUB', amount: 1000, status: 'issued',
  ...money[i < 4 ? i : 0],
}));
const line = { id: oid(800), title: 'Крепёж стальной', article: 'КС-42', priceHint: 1000, qty: 5, unit: 'шт', status: 'ordered' };
const button = (page, name) => page.locator('.invl-tab').getByRole('button', { name, exact: true });
const row = (page, i) => page.locator('.invl-list tr[data-id="' + invoices[i].id + '"]');
const simplify = value => value.replace(/\s+/g, ' ').trim();

let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser() }); });
after(async () => { await browser?.close(); });

async function fixture(t, canMoney = true) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(6000);
  const errors = [], calls = [], resume = Promise.withResolvers();
  t.after(async () => {
    resume.resolve();
    await page.close();
    assert.deepEqual(errors, []);
  });
  const user = { id: oid(999), role: 'manager', sections: ['requests'], canMoney };
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(person => {
    localStorage.setItem('dca_user', JSON.stringify(person));
    localStorage.setItem('dca_access', 'fixture');
    localStorage.setItem('dca_refresh', 'fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin || !['HEAD', 'GET'].includes(req.method())) {
      errors.push(req.method() + ' ' + path);
      return route.abort();
    }
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/supply/invoices') {
      const q = url.searchParams.get('q'), p = Number(url.searchParams.get('page'));
      const limit = Number(url.searchParams.get('limit'));
      calls.push({ q, p, limit });
      const result = q ? [line.title, line.article].includes(q) ? [invoices[0]] : [] : invoices;
      if (p === 2) await resume.promise;
      const items = result.slice((p - 1) * limit, p * limit);
      const sum = result.reduce((s, invoice) => s + invoice.amount, 0);
      return route.fulfill({ json: { items, total: result.length, sum, page: p, limit } });
    }
    if (path === '/api/supply/invoices/' + invoices[0].id) {
      return route.fulfill({ json: { ...invoices[0], requests: [line] } });
    }
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 30, counts: {}, metrics: {}, feed: [], week: [] } });
  });
  await page.goto(origin + '/app/#requests?tab=invoices');
  await row(page, 0).waitFor();
  return { page, calls, resume };
}

test('C366 · 86 · вложенные группы, платёжные данные и сохранение списка при подгрузке', async t => {
  const { page, calls, resume } = await fixture(t);
  const list = page.locator('.invl-list');
  const groups = list.locator('tr.registry-group:not(.registry-subgroup)');
  const states = list.locator('tr.registry-subgroup');
  const grouped = button(page, 'По поставщику и оплате');
  assert.equal(await grouped.count(), 1);
  assert.equal(await grouped.getAttribute('aria-pressed'), 'true');
  assert.equal(await groups.count(), 3);
  assert.equal(await states.count(), 6);
  const headings = await groups.allInnerTexts();
  assert.ok(headings.every(x => x.includes('из загруженных')));
  assert.equal(headings.filter(x => x.includes('Механика')).length, 2);
  assert.match(simplify(headings[0]), /Механика · 1 4 из загруженных/);
  assert.match(simplify(headings[1]), /Механика · 2 1 из загруженных/);
  assert.doesNotMatch([...headings, ...await states.allInnerTexts()].join(' '), /₽/);
  const labels = await states.allInnerTexts();
  for (const label of ['Частично оплачен', 'Не оплачен', 'Оплачен', 'Оплата не указана']) {
    assert.ok(labels.some(x => x.includes(label)), label);
  }
  assert.match(simplify(await row(page, 0).innerText()), /Первая фирма/);
  assert.match(simplify(await row(page, 1).innerText()), /Вторая фирма/);
  const amounts = async i => (await row(page, i).locator('td').allInnerTexts()).map(simplify);
  const partial = await amounts(0);
  for (const value of ['1 000,00 ₽', '400,00 ₽', '600,00 ₽']) assert.ok(partial.includes(value), value);
  assert.ok((await amounts(1)).includes('0,00 ₽'));
  assert.ok((await amounts(2)).includes('0,00 ₽'));
  assert.ok((await amounts(3)).includes('Не указано'));
  assert.ok(!(await amounts(3)).includes('0,00 ₽'));
  await groups.first().getByRole('button').first().click();
  assert.equal(await row(page, 0).isVisible(), false);
  assert.equal(await row(page, 4).isVisible(), true);
  await groups.first().getByRole('button').first().click();
  await states.first().getByRole('button').press('Enter');
  assert.equal(await row(page, 0).isVisible(), false);
  assert.equal(await row(page, 1).isVisible(), true);
  await button(page, 'Свернуть группы').click();
  assert.equal(await list.locator('tr[data-id]:visible').count(), 0);
  await button(page, 'Раскрыть группы').click();
  assert.equal(await list.locator('tr[data-id]:visible').count(), 30);
  await button(page, 'Список').click();
  assert.equal(await groups.count(), 0);
  assert.deepEqual(await list.locator('tr[data-id]').evaluateAll(nodes => nodes.map(n => n.dataset.id)), invoices.slice(0, 30).map(x => x.id));
  await grouped.click();
  resume.resolve();
  await page.locator('.invl-foot').scrollIntoViewIfNeeded();
  await row(page, 30).waitFor();
  assert.equal(await groups.count(), 3);
  assert.equal(await states.count(), 6);
  assert.match(simplify(await groups.first().innerText()), /Механика · 1 5$/);
  assert.match(simplify(await states.first().innerText()), /Частично оплачен 2$/);
  assert.equal(await list.locator('tr[data-id]').nth(1).getAttribute('data-id'), invoices[30].id);
  assert.ok((await groups.allInnerTexts()).every(x => !x.includes('из загруженных')));
  assert.match(simplify(await page.locator('.invl-sum').innerText()), /31 000,00 ₽/);
  assert.equal(await list.locator('tr[data-id]').count(), 31);
  assert.deepEqual(calls.map(x => x.p), [1, 2]);

  const search = page.locator('.invl-tab input[placeholder*="№ счёта"]');
  for (const query of ['Нет совпадения', line.title, line.article]) {
    const response = page.waitForResponse(r => new URL(r.url()).searchParams.get('q') === query);
    await search.fill(query);
    await search.press('Enter');
    await response;
    if (query === 'Нет совпадения') {
      await list.getByText('По этим условиям счетов нет').waitFor();
      assert.equal(await groups.count(), 0);
      continue;
    }
    await row(page, 0).waitFor();
    assert.equal(await list.locator('tr[data-id]').count(), 1);
    assert.equal(await groups.count(), 1);
    assert.equal(calls.at(-1).p, 1);
  }
  await row(page, 0).getByRole('link').press('Enter');
  const panel = page.getByRole('dialog');
  await panel.getByText(line.title, { exact: true }).waitFor();
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('open'), invoices[0].id);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), line.article);
  assert.equal(await grouped.getAttribute('aria-pressed'), 'true');

  // При узком окне название и счётчик группы остаются видны на обоих краях таблицы.
  await page.setViewportSize({ width: 1024, height: 850 });
  await page.evaluate(() => { document.body.style.zoom = '1.25'; });
  const link = row(page, 0).getByRole('link');
  await link.focus();
  const checkHeadings = async () => {
    const visible = await list.locator('tr.registry-group button').evaluateAll(nodes => nodes.map(node => {
      const box = node.closest('.table-wrap').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      return text.left >= box.left - 1 && text.right <= box.right + 1;
    }));
    assert.deepEqual(visible, [true, true]);
  };
  await checkHeadings();
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => {
    const link = document.activeElement;
    const box = link.closest('.table-wrap');
    return box && link.closest('tr').lastElementChild.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1;
  });
  await checkHeadings();
});

test('C366 · 86 · без права на деньги скрыты суммы и группы оплаты', async t => {
  const { page } = await fixture(t, false);
  const list = page.locator('.invl-tab');
  assert.doesNotMatch(await list.innerText(), /₽|Частично оплачен|Не оплачен|Оплата не указана/);
  assert.equal(await button(page, 'По поставщику').getAttribute('aria-pressed'), 'true');
  assert.equal(await list.locator('tr.registry-group').count(), 3);
  assert.equal(await list.locator('tr.registry-subgroup').count(), 0);
  await button(page, 'Список').click();
  assert.doesNotMatch(await list.innerText(), /₽|Частично оплачен|Не оплачен|Оплата не указана/);
});
