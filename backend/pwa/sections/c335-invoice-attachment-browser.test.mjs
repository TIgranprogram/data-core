import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4335', src = new URL('../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const oid = value => String(value).padStart(24, '0');
const supplier = { id: oid(301), name: 'ПРОММЕТИЗ' }, payer = { id: oid(302), name: 'Наша организация' };
const photo = { id: oid(401), url: '/app/ui/catalog-art/types/bolt.webp', thumb: '/app/ui/catalog-art/types/bolt.webp' };
const list = rows => ({ items: rows, total: rows.length, page: 1, limit: 100, counts: {}, facets: {} });
async function textSpace(locator) {
  return locator.evaluate(element => {
    const style = getComputedStyle(element);
    const pad = property => parseFloat(style[property]) || 0;
    const text = document.createElement('span');
    Object.assign(text.style, {
      position: 'fixed', visibility: 'hidden', whiteSpace: 'pre',
      font: style.font, fontVariantNumeric: style.fontVariantNumeric, letterSpacing: style.letterSpacing,
    });
    text.textContent = element.value ?? element.textContent;
    document.body.append(text);
    const required = text.getBoundingClientRect().width;
    text.remove();
    const available = element.clientWidth - pad('paddingLeft') - pad('paddingRight');
    return { value: element.value ?? element.textContent, required, available };
  });
}
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, viewport) {
  const page = await browser.newPage({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  t.after(() => page.close());
  const invoiceId = oid(335);
  const rows = ['Силиконовая смазка', 'Винт М6', 'Гайка', 'Длинное название крепёжного изделия для сборки узла', 'Втулка', 'Шайба']
    .map((title, i) => ({
      id: oid(i + 1), num: 1166 + i, title, qty: 3, unit: i === 3 ? 'м' : 'шт',
      invoiceId, status: 'ordered', invoiceStatus: 'draft', invoiceCanAttach: true,
      priceHint: [100, 25, 30, null, 15, 20][i], supplierId: supplier.id, supplierName: supplier.name, photo: i === 0 ? photo : null,
    }));
  const invoice = { id: invoiceId, status: 'draft', version: 7, supplierId: supplier.id, supplierName: supplier.name,
    payerCompanyId: payer.id, payerName: payer.name, currency: 'RUB', fileIds: [oid(408)], files: [], deliveryAmount: 5, requests: rows };
  const writes = [], errors = [];
  const user = { id: 'manager', role: 'manager', canMoney: true, requestCartCreate: true, sections: ['requests'] };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c335-attachment' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL(file, src)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/supply/invoices/' + invoiceId) {
      if (req.method() === 'GET') return route.fulfill({ json: invoice });
      assert.equal(req.method(), 'PATCH');
      const body = req.postDataJSON();
      writes.push(body);
      for (const change of body.attachment.lines) {
        const row = rows.find(row => row.id === change.id);
        if (change.qty !== undefined) row.qty = change.qty;
        if (change.amount !== undefined) row.priceHint = change.amount;
      }
      Object.assign(invoice, { no: body.no, status: 'issued', version: invoice.version + 1 });
      return route.fulfill({ json: invoice });
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/incomes/lookups') return route.fulfill({ json: { companies: [payer] } });
    if (path === '/api/partners') return route.fulfill({ json: list([supplier]) });
    if (path === '/api/supply/lookups') return route.fulfill({ json: { invoiceTypes: [], suppliers: [], categories: [], companies: [] } });
    if (path === '/api/supply/requests') return route.fulfill({ json: list(url.searchParams.get('status')?.includes('ordered') ? rows : []) });
    return route.fulfill({ json: list([]) });
  });
  const board = () => page.goto(origin + '/app/#requests?view=board');
  async function open() {
    await page.locator('[data-ordered-invoice="' + invoiceId + '"] > .k-headbar').getByRole('button', { name: 'Привязать счёт' }).click();
    return page.getByRole('dialog');
  }
  await board();
  return { page, open, board, writes, invoice, rows, errors };
}

for (const theme of ['light', 'soft', 'dark']) {
  test('C335 привязка: цены и итог помещаются без обрезания · ' + theme, async t => {
    const { page, open, rows } = await fixture(t, theme, { width: 1440, height: 900 });
    const panel = await open();
    const table = panel.getByRole('table', { name: 'Товары счёта' });
    const amount = i => table.getByLabel('Сумма строки: ' + rows[i].title, { exact: true });
    const price = i => table.getByLabel('Цена за единицу: ' + rows[i].title, { exact: true });
    const total = table.locator('.invoice-attach-total .num');
    const totals = ['300', '37037,01', '37037,02', '0', '49057,75', '20'];
    for (const [i, value] of totals.entries()) await amount(i).fill(value);
    await table.locator('tbody img').first().evaluate(img => img.decode());
    await amount(5).blur();
    assert.equal(await price(0).inputValue(), '100,00');
    assert.equal(await price(1).inputValue(), '12345,67');
    assert.equal(await price(2).inputValue(), '12345,67');
    const rounded = i => price(i).locator('..').locator('[data-price-rounded]');
    assert.equal(await rounded(1).isVisible(), false);
    assert.equal(await rounded(2).isVisible(), true);
    assert.equal((await total.textContent()).replace(/\s/g, ''), '123456,78₽');

    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 980, 380, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await price(0).scrollIntoViewIfNeeded();
      const fields = [price(0), price(1), price(2), amount(4)];
      const quantityLabel = table.locator('.invoice-attach-quantity .invoice-attach-cell-label').first();
      if (await quantityLabel.isVisible()) fields.push(quantityLabel);
      const inputs = await Promise.all(fields.map(textSpace));
      const panelWidth = await table.evaluate(el => el.parentElement.clientWidth);
      for (const { value, required, available } of inputs) {
        assert.ok(available >= required + 1, `${theme}/${width} (таблица ${panelWidth}px): ${value} занимает ${required}px, доступно ${available}px`);
      }
      const totalFits = await total.evaluate(node => {
        const cell = node.closest('td'), style = getComputedStyle(cell);
        const inner = cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return node.getBoundingClientRect().width <= inner + 1;
      });
      assert.ok(totalFits, `${theme}/${width}: итог не помещается в ячейку`);
      const scrollWidth = await table.evaluate(el => el.parentElement.scrollWidth);
      assert.ok(scrollWidth <= panelWidth + 1, `${theme}/${width}: таблица ${panelWidth}px, содержимое ${scrollWidth}px`);
      assert.ok(await table.locator('tbody img').first().evaluate(img => img.getBoundingClientRect().width >= 44));
      if (process.env.C335_ATTACH_EVIDENCE && (width === 1440 || width === 380)) {
        await mkdir(process.env.C335_ATTACH_EVIDENCE, { recursive: true });
        if (width === 380) await page.setViewportSize({ width, height: 2000 });
        await table.screenshot({ path: join(process.env.C335_ATTACH_EVIDENCE, `C335-attach-width-${theme}-${width}.png`), animations: 'disabled' });
      }
    }
  });
}

for (const [theme, width] of [['light', 1440], ['soft', 1120], ['dark', 380]]) {
  test('C335 привязка: количество, цена и сумма в одной записи · ' + theme, async t => {
    const { page, open, board, writes, invoice, rows, errors } = await fixture(t, theme, { width, height: 900 });
    let panel = await open();
    const get = title => panel.getByLabel(title, { exact: true });
    const quantity = index => get('Количество: ' + rows[index].title);
    const price = index => get('Цена за единицу: ' + rows[index].title);
    const amount = index => get('Сумма строки: ' + rows[index].title);
    const mark = index => price(index).locator('..').locator('[data-price-rounded]');
    const priceWidth = index => price(index).evaluate(element => element.clientWidth);
    await quantity(0).fill('9');
    await panel.getByRole('button', { name: 'Отмена', exact: true }).click();
    await page.getByRole('button', { name: 'Да, отменить', exact: true }).click();
    assert.deepEqual(writes, []);
    await board();
    panel = await open();
    await quantity(0).waitFor();
    assert.equal(await quantity(0).inputValue(), '3');
    assert.equal(await amount(3).inputValue(), '');
    assert.equal(await price(3).inputValue(), '');
    assert.equal(await mark(3).isVisible(), false);
    assert.equal(await mark(2).isVisible(), false);
    assert.equal(await price(5).inputValue(), '6,67');
    assert.equal(await amount(5).inputValue(), '20');
    assert.equal(await mark(5).isVisible(), true);
    const originalWidth = await priceWidth(0);
    await quantity(0).fill('7');
    assert.equal(await amount(0).inputValue(), '100');
    assert.equal(await price(0).inputValue(), '14,29');
    assert.equal(await mark(0).isVisible(), true);
    await price(0).fill('14,25');
    assert.equal(await amount(0).inputValue(), '99,75');
    assert.equal(await mark(0).isVisible(), false);
    assert.equal(await price(0).getAttribute('aria-describedby'), null);
    assert.equal(await priceWidth(0), originalWidth);
    await quantity(0).fill('8');
    assert.equal(await amount(0).inputValue(), '114,00');
    await amount(0).fill('100,01');
    assert.equal(await price(0).inputValue(), '12,50');
    const explanation = 'Цена округлена, в счёте сохранится точная сумма строки';
    assert.equal(await mark(0).isVisible(), true);
    assert.equal(await mark(0).textContent(), '≈');
    assert.equal(await mark(0).getAttribute('title'), explanation);
    const descriptionId = await price(0).getAttribute('aria-describedby');
    assert.equal(await panel.locator('[id="' + descriptionId + '"]').textContent(), explanation);
    assert.equal(await priceWidth(0), originalWidth);
    await quantity(1).fill('4');
    assert.equal(await amount(1).inputValue(), '25');
    await amount(3).fill('0');
    await get('№ счёта').fill('СЧ-335');
    await get('Дата счёта').fill('2026-12-15');
    await get('Комментарий').fill('Сохранить примечание');
    assert.equal(await get('Стоимость доставки').inputValue(), '5');

    const table = panel.getByRole('table', { name: 'Товары счёта' });
    assert.equal(await table.locator('tbody tr').count(), 6);
    const picture = await table.locator('tbody img').first().evaluate(async img => { await img.decode(); return img.naturalWidth; });
    assert.ok(picture > 0);
    assert.ok(await table.locator('.invoice-attach-quantity').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1)));
    assert.ok(await table.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1));
    await quantity(0).scrollIntoViewIfNeeded();
    if (process.env.C335_ATTACH_EVIDENCE) {
      await mkdir(process.env.C335_ATTACH_EVIDENCE, { recursive: true });
      await page.screenshot({ path: join(process.env.C335_ATTACH_EVIDENCE, 'C335-attach-rounded-' + theme + '.png'), animations: 'disabled' });
    }
    await panel.getByRole('button', { name: 'Привязать счёт', exact: true }).click();
    await panel.locator('[data-invoice-operation="attach"]').waitFor({ state: 'hidden' });
    assert.equal(writes.length, 1);
    const [body] = writes;
    assert.deepEqual(body.attachment.lines, [
      { id: rows[0].id, qty: 8, amount: 100.01 }, { id: rows[1].id, qty: 4 }, { id: rows[2].id },
      { id: rows[3].id, amount: 0 }, { id: rows[4].id }, { id: rows[5].id },
    ]);
    assert.equal(body.attachment.version, 7);
    assert.equal(body.attachment.deliveryAmount, 5);
    assert.equal(body.note, 'Сохранить примечание');
    assert.deepEqual(body.fileIds, [oid(408)]);
    assert.equal(invoice.requests[0].qty, 8);
    assert.deepEqual(errors, []);
  });
}
