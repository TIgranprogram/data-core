import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4354';
const assets = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const items = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
const oid = value => String(value).padStart(24, '0');
const invoices = Array.from({ length: 31 }, (_, i) => ({
  id: oid(i + 100), status: 'draft', no: 'А-' + (100 + i), supplierName: 'Учебный поставщик', supplierId: oid(410),
  version: 1, requests: [], amount: 0,
}));

async function fixture(t, query = 'Учебный', editing = false, width = 1440) {
  const canMoney = true;
  const invoice = { ...invoices[28], ...(editing && { status: 'issued', date: '2026-12-01', payerCompanyId: oid(701) }) };
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(6500);
  const user = { id: oid(700), role: 'manager', sections: ['requests'], canMoney, canEdit: editing };
  const writes = [], errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
  }, user);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (!['GET', 'HEAD'].includes(req.method())) {
      writes.push([req.method(), path]);
      if (editing && req.method() === 'PATCH' && path === '/api/supply/invoices/' + invoice.id) {
        invoice.no = req.postDataJSON().no;
        invoice.version++;
        return route.fulfill({ json: invoice });
      }
      return route.abort();
    }
    if (path === '/api/supply/invoices') {
      if (editing) {
        if (writes.length) await resume.promise;
        const q = url.searchParams.get('q');
        return route.fulfill({ json: items([invoice, invoices[29]].filter(row => q && row.no.includes(q))) });
      }
      if (url.searchParams.get('q') !== 'Учебный') return route.fulfill({ json: items([]) });
      const p = Number(url.searchParams.get('page'));
      if (p === 2) { await resume.promise; }
      return route.fulfill({ json: { ...items(invoices.slice((p - 1) * 30, p * 30)), page: p, total: invoices.length, limit: 30 } });
    }
    if (path === '/api/supply/invoices/' + invoice.id) return route.fulfill({ json: invoice });
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c357-test' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, assets)) }); }
      catch (err) { if (err.code !== 'ENOENT') throw err; return route.fulfill({ status: 404 }); }
    }
    if (editing && path === '/api/incomes/lookups') return route.fulfill({ json: { companies: [{ id: invoice.payerCompanyId, name: 'Фирма' }] } });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    return route.fulfill({ json: items([]) });
  });
  await page.goto(origin + '/app/#requests?tab=invoices');
  const search = page.locator('.invl-tab input[placeholder*="№ счёта"]');
  await search.fill(query);
  await search.press('Enter');
  const opener = page.locator('.invl-list tr[data-id="' + invoice.id + '"] a');
  await opener.waitFor();
  return { page, opener, search, resume, writes, errors, invoice };
}

test('C357 · крайняя колонка счёта доступна с клавиатуры при 1024 px и 125%', async t => {
  const { page, opener, resume } = await fixture(t, 'Учебный', false, 1024);
  await page.evaluate(() => {
    document.body.style.zoom = '1.25';
    document.documentElement.dataset.theme = 'dark';
  });
  resume.resolve();
  await opener.scrollIntoViewIfNeeded();
  await page.locator('.invl-list tr[data-id="' + invoices[30].id + '"]').waitFor({ state: 'attached' });
  await opener.focus();
  await page.keyboard.down('ArrowRight');
  for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await page.waitForFunction(() => {
    const link = document.activeElement;
    const box = link.closest('.table-wrap');
    const cell = link.closest('tr')?.lastElementChild;
    return box && cell && cell.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1;
  });
  assert.ok(await opener.evaluate(el => el === document.activeElement));
});

for (const theme of ['light', 'dark']) for (const late of [false, true]) {
  test('C357 · Возврат к счёту после подгрузки следующей страницы · ' + theme + (late ? ' после закрытия' : ' в карточке'), async t => {
    const { page, opener, search, resume, writes, errors } = await fixture(t);
    await page.evaluate(async theme => {
      document.documentElement.dataset.theme = theme;
      await document.fonts.ready;
    }, theme);
    const queued = page.waitForRequest(req => req.url().includes('/api/supply/invoices?') && new URL(req.url()).searchParams.get('page') === '2');
    await opener.scrollIntoViewIfNeeded();
    await queued;
    const y = await opener.evaluate(el => el.getBoundingClientRect().top);
    await opener.press('Enter');
    const panel = page.getByRole('dialog');
    await panel.locator('.drawer-kind').waitFor();
    async function finishPage() {
      resume.resolve();
      await page.locator('.invl-list tr[data-id="' + invoices[30].id + '"]').waitFor({ state: 'attached' });
    }
    if (!late) await finishPage();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement !== document.body);
    if (late) await finishPage();
    assert.equal(await search.inputValue(), 'Учебный');
    assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    assert.ok(Math.abs((await opener.evaluate(el => el.getBoundingClientRect().top)) - y) < 2);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  });
}

for (const [mode, query] of [['в карточке', 'А-128'], ['после закрытия', 'А-12'], ['после смены фокуса', 'А-12']]) {
  test('C357 · номер вышел из отбора, ответ ' + mode, async t => {
    const { page, opener, search, resume, writes, errors, invoice } = await fixture(t, query, true);
    await opener.press('Enter');
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('button', { name: 'Ещё действия' }).click();
    await drawer.getByText('Реквизиты счёта', { exact: true }).filter({ visible: true }).last().click();
    const form = drawer.locator('[data-invoice-operation="meta"]');
    await form.locator('[name=no]').fill('Б-999');
    await drawer.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await form.waitFor({ state: 'hidden' });
    const refresh = async () => {
      resume.resolve();
      await opener.waitFor({ state: 'detached' });
    };
    if (mode === 'в карточке') await refresh();
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    const other = page.getByLabel('С даты', { exact: true });
    const moved = mode === 'после смены фокуса';
    if (mode !== 'в карточке') {
      await page.waitForFunction(() => document.activeElement?.matches('.invl-list a'));
      if (moved) {
        await page.locator('.invl-tab').getByRole('button', { name: 'Фильтры', exact: true }).click();
        await other.click();
        assert.equal(await other.evaluate(el => el === document.activeElement), true);
      }
      await refresh();
    }
    await page.waitForFunction(el => el === document.activeElement, await (moved ? other : search).elementHandle());
    assert.equal(await search.inputValue(), query);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('q'), query);
    assert.equal(invoice.no, 'Б-999');
    assert.deepEqual(writes, [['PATCH', '/api/supply/invoices/' + invoice.id]]);
    assert.deepEqual(await page.locator('.invl-list tr[data-id]').evaluateAll(rows => rows.map(row => row.dataset.id)),
      query === 'А-128' ? [] : [invoices[29].id]);
    assert.deepEqual(errors, []);
  });
}
