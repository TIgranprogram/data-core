import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://receipt98.invalid';
const root = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

for (const theme of ['light', 'soft', 'dark']) test('98 · сверка частичной приёмки, выбор и приход · ' + theme, async t => {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4500);
  const errors = [], writes = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const first = { id: '98', title: 'Болт М10', unit: 'шт', materialId: 'm98', status: 'ordered',
    receiptOrderedQty: 10, receivedQty: 4, qty: 6, paid: true };
  const rows = [first, { id: '99', title: 'Труба', qty: 7, unit: 'м', status: 'ordered' }];
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%"><link rel="stylesheet" href="ui/tokens.css">' +
      '<link rel="stylesheet" href="ui/base.css"><link rel="stylesheet" href="ui/list.css"><link rel="stylesheet" href="ui/form.css">' +
      '<link rel="stylesheet" href="ui/screens.css"><link rel="stylesheet" href="ui/panels.css"><link rel="stylesheet" href="ui/kit/kit.css"><body></body></html>' });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5), root);
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
    }
    if (req.method() === 'POST' && url.pathname === '/api/supply/requests/98/receive') {
      writes.push(req.postDataJSON());
      return route.fulfill({ status: 201, json: { ...first, status: 'received', receivedQty: 6 } });
    }
    errors.push(req.method() + ' ' + url.pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async rows => {
    const { acceptRequestSelection } = await import('./sections/ops.js');
    window.finished = acceptRequestSelection('Приёмка № 98', rows);
  }, rows);
  const lines = page.locator('.ops-arr-dlg .k-row');
  const line = lines.first(), second = lines.last();
  const field = line.locator('[inputmode=decimal]'), check = line.locator('[type=checkbox]');
  await field.waitFor();
  assert.equal(await field.inputValue(), '6');
  assert.equal(await second.locator('[type=checkbox]').isDisabled(), true);
  assert.equal(await second.locator('a').getAttribute('href'), '#requests?of=reqreceive&open=99');
  const summary = await line.innerText();
  assert.match(summary, /По документам 10 шт/);
  assert.match(summary, /Оприходовано 4 шт/);
  assert.match(summary, /В корзине 6 шт/);
  assert.match(await second.innerText(), /В корзине 0 м/);
  await field.fill('2,5');
  assert.match(await line.innerText(), /В корзине 2,5 шт/);
  await check.press('Space');
  assert.match(await line.innerText(), /В корзине 0 шт/);
  await check.press('Space');
  assert.equal(await field.inputValue(), '2,5');
  await field.fill('');
  assert.match(await line.innerText(), /В корзине —/);
  await field.fill('2');
  assert.match(await line.innerText(), /В корзине 2 шт/);
  assert.deepEqual(writes, []);
  await page.getByRole('button', { name: 'Принять отмеченное' }).press('Enter');
  const result = await page.evaluate(() => window.finished);
  assert.deepEqual(result.succeededIds, ['98']);
  assert.deepEqual(writes, [{ qty: 2, clientUid: 'arr-98-2' }]);
});
