import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const require = createRequire(import.meta.url);
const JSZip = createRequire(require.resolve('exceljs'))('jszip');
const PDFDocument = require('pdfkit');
const base = 'http://127.0.0.1:4352';
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const catalogue = Array.from({ length: 60 }, (_, i) => ({
  id: String(13 + i).padStart(24, '0'), number: 'КП-2026-0' + (13 + i),
  date: '2026-12-18', companyName: 'СпортИН-ЮГ', customer: 'Заказчик ' + (i + 1),
  total: 480000 + i * 1200, status: i < 12 ? 'draft' : 'sent',
}));
const rows = catalogue.slice(0, 15);
const files = new Map();
let browser;
before(async () => {
  for (const row of catalogue) {
    const doc = new PDFDocument();
    doc.text(row.id);
    doc.end();
    const chunks = [];
    for await (const chunk of doc) chunks.push(chunk);
    files.set(row.id, Buffer.concat(chunks));
  }
  browser = await chromium.launch({ executablePath: findBrowser(), args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
});
after(async () => browser?.close());

async function fixture(t, theme, role = 'manager', canMoney = true, source = rows) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const user = { id: 'c352', role, displayName: 'Проверка КП', sections: ['offers'], canMoney };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme });
  const errors = [], downloads = [], calls = [];
  const state = { lists: [] };
  page.on('pageerror', e => errors.push(e.message));
  page.on('download', d => downloads.push(d));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== base) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL('../' + file, import.meta.url)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path.startsWith('/api/offers') && req.method() !== 'GET') errors.push(req.method() + path);
    if (path === '/api/offers') {
      const p = url.searchParams, pageNo = Number(p.get('page')) || 1, limit = Number(p.get('limit')) || 25;
      state.lists.push({ pageNo, limit });
      const filtered = source.filter(r => (!p.get('status') || r.status === p.get('status')) && r.number.includes(p.get('q') || p.get('search') || ''));
      if (state.changed && limit === 100) filtered.pop();
      return route.fulfill({ json: { page: pageNo, limit, items: filtered.slice((pageNo - 1) * limit, pageNo * limit), total: filtered.length, counts: { draft: 12, sent: 3 } } });
    }
    const match = path.match(/^\/api\/offers\/(\d+)\/pdf$/);
    if (match) {
      const id = match[1];
      calls.push(id);
      if (state.hold) await state.hold;
      if (id === state.denied) return route.fulfill({ status: 403, json: { message: 'Нет доступа к этому КП' } });
      const { number } = catalogue.find(r => r.id === id);
      return route.fulfill({ contentType: 'application/pdf', body: files.get(id), headers: { 'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(number + '.pdf') } });
    }
    return route.fulfill({ json: { items: [], total: 0, page: 1, limit: 25, counts: {} } });
  });
  await page.goto(base + '/app/#offers');
  await page.getByText(rows[0].number, { exact: true }).first().waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const box = i => page.locator('input.pick-cb[data-id="' + source[i].id + '"]:visible');
  const btn = name => page.getByRole('button', { name });
  const zip = btn(/Скачать ZIP/);
  const all = btn(/Выбрать все/);
  async function shot(key) {
    if (!process.env.C352_SCREENSHOTS) return;
    await mkdir(process.env.C352_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.C352_SCREENSHOTS, theme + '-' + key + '.png') });
  }
  async function download(expected) {
    const start = calls.length;
    const [file] = await Promise.all([page.waitForEvent('download'), zip.click()]);
    assert.match(file.suggestedFilename(), /\.zip$/i);
    const archive = await JSZip.loadAsync(await readFile(await file.path()), { checkCRC32: true });
    assert.deepEqual(Object.keys(archive.files).sort(), expected.map(r => r.number + '.pdf').sort());
    for (const r of expected) assert.deepEqual(await archive.file(r.number + '.pdf').async('nodebuffer'), files.get(r.id));
    assert.deepEqual(calls.slice(start).sort(), expected.map(r => r.id).sort());
    assert.deepEqual(errors, []);
  }
  return { page, state, errors, calls, downloads, zip, all, box, btn, shot, download };
}

test('C352 · два выбранных, все страницы, сброс и фильтр', async t => {
  const { page, box, btn, all, zip, download, shot } = await fixture(t, 'light');
  await shot('start');
  assert.ok(await zip.isDisabled());
  await box(0).check();
  await box(2).check();
  await shot('pair');
  await download([rows[0], rows[2]]);
  await all.click();
  await btn(/Скачать ZIP.*15/).waitFor();
  await shot('all');
  await download(rows);
  await page.getByLabel('Все статусы', { exact: true }).selectOption('draft');
  await btn(/Выбрать все.*12/).waitFor();
  assert.equal(await box(0).isChecked(), false);
  await all.click();
  await btn(/Снять выбор/).click();
  assert.ok(!(await zip.isVisible()) || await zip.isDisabled());
  await all.click();
  await download(rows.slice(0, 12));
});

test('C352 · запрет одного PDF исключает частичную выдачу, повтор после снятия запрета', async t => {
  const { page, box, state, errors, downloads, zip, download, shot } = await fixture(t, 'dark', 'user');
  await box(0).check();
  await box(2).check();
  await shot('pair');
  state.denied = rows[2].id;
  let release;
  state.hold = new Promise(resolve => { release = resolve; });
  await zip.click();
  try {
    assert.ok(await zip.isDisabled() || !(await zip.isVisible()));
    await shot('busy');
  } finally { release(); }
  await page.getByText(/Нет доступа|Не удалось|Недостаточно прав/i).first().waitFor();
  await shot('error');
  assert.equal(downloads.length, 0);
  assert.deepEqual(errors, []);
  state.denied = null;
  await download([rows[0], rows[2]]);
});

test('C352 · без права на суммы нет пакетного скачивания', async t => {
  const { page, all, zip, calls } = await fixture(t, 'light', 'user', false);
  assert.equal(await page.locator('input.pick-cb').count(), 0);
  assert.ok(!(await zip.isVisible()) && !(await all.isVisible()));
  assert.deepEqual(calls, []);
});

test('C352 · потеря строки при выборе всех, подгрузка и выбор с двух страниц', async t => {
  const { page, all, zip, box, btn, state, download, downloads } = await fixture(t, 'light', 'manager', true, catalogue);
  await box(14).waitFor();
  await all.click();
  await btn(/Скачать ZIP.*60/).waitFor();
  await download(catalogue);
  await btn(/Снять выбор/).click();
  await box(0).check();
  await btn(/Показать ещё/).click();
  await box(25).waitFor();
  state.changed = true;
  await all.click();
  await page.getByText(/Список КП изменился/).first().waitFor();
  assert.ok(await box(0).isChecked());
  assert.equal(downloads.length, 1);
  state.changed = false;
  await box(25).check();
  assert.ok(await box(0).isChecked());
  assert.ok(state.lists.some(p => p.pageNo === 2));
  await download([rows[0], catalogue[25]]);
  await page.getByPlaceholder('КП, заказчик, объект, позиция…').fill('027');
  await btn(/Выбрать все · 1$/).waitFor();
  assert.ok(await zip.isDisabled());
  await all.click();
  await download([rows[14]]);
});
