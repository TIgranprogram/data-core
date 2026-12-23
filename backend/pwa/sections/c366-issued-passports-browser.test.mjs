import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://issued109.invalid';
const root = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html' };
const passport = {
  id: 'a'.repeat(24), passportNumber: '8109', name: 'Стойка', status: 'issued', orderNo: '71-26',
  date: '2026-10-28T00:00:00.000Z', issuedAt: '2026-10-31T21:15:00.000Z',
  updatedAt: '2026-11-20T11:00:00.000Z', pdfIssuedAt: '2026-11-22T09:00:00.000Z',
  presentationVersion: 1, revision: 2, revisionList: [
    { revision: 2, at: '2026-11-20T11:00:00.000Z', current: true },
    { revision: 1, at: '2026-11-09T21:15:00.000Z', current: false, byName: 'Ирина' },
  ],
};
const items = [
  passport,
  { id: 'b'.repeat(24), passportNumber: '8108', name: 'Скамья', source: 'sheet:Pasports', issuedAt: passport.issuedAt, date: '2025-03-01T00:00:00.000Z', updatedAt: passport.updatedAt },
  { id: 'c'.repeat(24), name: 'Горка', status: 'draft', date: passport.date, issuedAt: passport.issuedAt },
  { id: 'd'.repeat(24), passportNumber: '8107', name: 'Мост', presentationVersion: 1, status: 'annulled', issuedAt: '2026-10-31T20:59:59Z', annulledAt: passport.updatedAt },
  { id: 'e'.repeat(24), name: 'Шест', passportNumber: '8106', status: 'issued', source: 'ready-file', issuedAt: '2026-10-30T12:15:01Z' },
  { id: 'f'.repeat(24), name: 'Лестница', passportNumber: '8105', status: 'issued', presentationVersion: 1, issuedAt: 'invalid' },
];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, theme = 'light', view = 'table') {
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 }, deviceScaleFactor: 1.25, timezoneId: 'America/New_York', serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(4500);
  const errors = [], writes = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); assert.deepEqual(writes, []); });
  const user = { id: 'actor', role: 'manager', displayName: 'Менеджер', sections: ['docs'], canMoney: false };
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
    if (path === '/api/passports') return route.fulfill({ json: { items, total: items.length, page: 1, limit: 50 } });
    if (path === '/api/passports/' + passport.id) return route.fulfill({ json: passport });
    if (path === '/api/passports/last-numbers') return route.fulfill({ json: { last: 8109 } });
    if (path === '/api/passports/facets') return route.fulfill({ json: { categories: [], customers: [], suppliers: [], years: [], months: [] } });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#docs?tab=archive&view=' + view);
  await page.getByText('Стойка', { exact: true }).first().waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  const shot = async name => {
    if (process.env.C366_ISSUED_EVIDENCE) await page.screenshot({ path: join(process.env.C366_ISSUED_EVIDENCE, [process.env.C366_ISSUED_PHASE, theme, name].join('-') + '.png'), animations: 'disabled' });
  };
  return { page, shot };
}

for (const theme of ['light', 'dark', 'soft']) test('109 · выпуск отличим от даты паспорта и изменения · ' + theme, async t => {
  const { page, shot } = await fixture(t, theme);
  await shot('table');
  const row = page.getByRole('row').filter({ hasText: 'Стойка' });
  assert.equal(await row.count(), 1);
  assert.match(await row.innerText(), /28\.10\.2026/);
  assert.match(await row.innerText(), /01\.11\.2026/);
  assert.doesNotMatch(await row.innerText(), /20\.11\.2026|22\.11\.2026/);
  assert.equal(await page.getByRole('columnheader', { name: /Дата выпуска/i }).count(), 1);
  assert.equal(await page.getByRole('columnheader', { name: /Дата паспорта/i }).count(), 1);
  assert.ok(await row.evaluate(el => { const table = el.closest('table'); return table.offsetWidth <= table.parentElement.clientWidth + 1; }));
  assert.ok(await row.locator('td').evaluateAll(cells => cells.filter(cell => /^\d\d\./.test(cell.innerText)).every(cell => cell.clientWidth >= cell.scrollWidth - 1)));
});

test('109 · даты выпуска нет у черновика, миграции и ошибки. У готового файла и аннулированного сохраняется выпуск', async t => {
  const { page } = await fixture(t);
  const issue = await page.locator('thead th').evaluateAll(th => th.findIndex(cell => /Дата выпуска/i.test(cell.textContent)));
  assert.ok(issue >= 0);
  const cell = title => page.getByRole('row').filter({ hasText: title }).locator('td').nth(issue).innerText();
  for (const title of ['Горка', 'Скамья', 'Лестница']) assert.equal(await cell(title), '—');
  assert.equal(await cell('Мост'), '31.10.2026');
  assert.equal(await cell('Шест'), '30.10.2026');
});

test('109 · версии одного номера, смена редакции не подменяет выпуск', async t => {
  const { page, shot } = await fixture(t);
  await page.getByText('Стойка', { exact: true }).first().click();
  const panel = page.locator('aside.drawer:visible');
  await panel.getByText(/^Версии/).first().press('Enter');
  const block = panel.locator('details').filter({ hasText: 'Версии паспорта' }).last();
  await block.waitFor();
  if (!await block.evaluate(el => el.open)) await block.locator('summary').press('Enter');
  const versions = panel.getByRole('table', { name: 'Версии паспорта' });
  await versions.waitFor();
  await shot('versions');
  assert.equal(await versions.locator('tbody tr').count(), 2);
  assert.match(await panel.innerText(), /8109/);
  assert.match(await panel.innerText(), /Дата выпуска\s+01\.11\.2026/i);
  assert.match(await versions.innerText(), /Дата изменения/i);
  assert.match(await versions.getByText(/Версия 2/).locator('..').innerText(), /20\.11\.2026/);
  assert.match(await versions.getByText(/Версия 1/).locator('..').innerText(), /10\.11\.2026/);
});

test('109 · в галерее видна дата выпуска, неизвестный выпуск не заменяется датой импорта', async t => {
  const { page, shot } = await fixture(t, 'dark', 'gallery');
  await shot('gallery');
  const body = await page.locator('.docs-body').innerText();
  assert.match(body, /№ 8109[^\n]*28\.10\.2026[^\n]*Выпуск 01\.11\.2026/);
  assert.doesNotMatch(body, /№ 8108[^\n]*Выпуск/);
});
