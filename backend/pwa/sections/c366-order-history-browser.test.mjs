import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://history107.invalid';
const root = new URL('../', import.meta.url);
const shipment = { at: '2026-12-31T21:15:42Z', type: 'shipment', who: 'Дарья Миронова', title: 'Отгрузка ОТ-8 от 01.01.2027',
  text: 'Турник — 2 шт (до завершения изготовления). Причина: Частичная отгрузка' };
const change = { at: '2026-12-31T21:15:01Z', type: 'change', who: 'Павел Серов', title: 'Заказ 77', text: 'Этап: Готов → Частично отгружен' };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, { theme = 'light', events = [shipment, change], delay } = {}) {
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Europe/London', viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [], queries = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { delay?.resolve(); await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin || req.method() !== 'GET') { errors.push(req.method() + ' ' + url.pathname); return route.abort(); }
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%">' +
      ['tokens', 'base', 'list', 'form', 'screens', 'panels', 'kit/kit'].map(name => '<link rel="stylesheet" href="ui/' + name + '.css">').join('') +
      '<body><main style="width:560px"></main></body></html>' });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
    }
    if (url.pathname === '/api/salesorders/77/history') {
      const query = Object.fromEntries(url.searchParams);
      queries.push(query);
      if (query.type === 'change' && delay) await delay.promise;
      const items = events.filter(x => (!query.type || x.type === query.type) && (!query.search || (x.title + ' ' + x.text).includes(query.search)));
      return route.fulfill({ json: { items, total: items.length } });
    }
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async () => {
    const { historyBlock } = await import('./sections/order-shipments.js');
    document.querySelector('main').append(historyBlock({ id: '77' }));
  });
  assert.equal(queries.length, 0);
  await page.locator('summary').press('Enter');
  const rows = page.getByRole('listitem');
  await rows.first().waitFor();
  return { page, queries, rows, choose: name => page.getByRole('button', { name, exact: true }).press('Enter') };
}

for (const theme of ['light', 'dark', 'soft']) {
  test('107 · события одной минуты различимы, у каждого свой автор и изменение · ' + theme, async t => {
    const { page, rows } = await fixture(t, { theme });
    assert.equal(await rows.count(), 2);
    for (const [i, event] of [shipment, change].entries()) {
      const row = rows.nth(i), content = await row.innerText();
      for (const field of [event.title, event.who, event.text]) assert.ok(content.includes(field), content);
      assert.ok(content.includes('01.01.2027') && content.includes(i ? '00:15:01' : '00:15:42') && content.includes('МСК'), content);
    }
    assert.ok(await page.locator('details').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await page.getByRole('group', { name: 'Тип событий' }).evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  });
}

test('107 · подписи фильтров не перекрываются, при поиске сохраняется выбранный тип', async t => {
  const { page, queries, rows, choose } = await fixture(t);
  const clipped = await page.getByRole('group', { name: 'Тип событий' }).getByRole('button')
    .evaluateAll(buttons => buttons.filter(b => b.scrollWidth > b.clientWidth + 1).map(b => b.textContent));
  assert.deepEqual(clipped, []);
  await choose('Отгрузки');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  assert.ok((await rows.first().innerText()).includes(shipment.who));
  await page.getByLabel('Поиск по истории').fill('Этап');
  await page.getByText('Событий нет', { exact: true }).waitFor();
  assert.deepEqual(queries.at(-1), { type: 'shipment', search: 'Этап' });
  await choose('Все');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  assert.ok((await rows.first().innerText()).includes(change.who));
  assert.deepEqual(queries.at(-1), { search: 'Этап' });
});

test('107 · запоздалый ответ изменений не подменяет выбранные отгрузки', async t => {
  const delay = Promise.withResolvers();
  const { page, rows, choose } = await fixture(t, { delay });
  const slow = page.waitForRequest(/history\?type=change/);
  await choose('Изменения');
  await slow;
  await choose('Отгрузки');
  await rows.first().waitFor();
  assert.ok((await rows.first().innerText()).includes(shipment.who));
  const finished = page.waitForEvent('requestfinished', r => r.url().endsWith('history?type=change'));
  delay.resolve();
  await finished;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok((await rows.first().innerText()).includes(shipment.who));
  assert.equal(await page.getByRole('button', { name: 'Отгрузки' }).getAttribute('aria-pressed'), 'true');
});

test('107 · у события без автора и точного времени нет выдуманных данных', async t => {
  const { rows } = await fixture(t, { events: [{ ...shipment, who: null, at: '2026-12-27' }] });
  assert.match(await rows.innerText(), /27\.12\.2026/);
  assert.doesNotMatch(await rows.innerText(), /\d\d:\d\d/);
  assert.match(await rows.innerText(), /Ответственный не указан/);
  assert.doesNotMatch(await rows.innerText(), /null|undefined|Invalid Date/);
});
