import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C303: поздний ответ списка не возвращает отправленную корзину', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const origin = 'http://localhost:4280';
  const assets = new URL('../', import.meta.url);
  await page.route(origin + '/app/**', async route => {
    const file = new URL(route.request().url()).pathname.slice('/app/'.length);
    if (!file) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(file, assets)) });
  });
  await page.goto(origin + '/app/');
  const result = await page.evaluate(async () => {
    const submitted = { id: 'BASKET-SENT00', rows: [] };
    const other = { id: 'BASKET-KEEP00', rows: [] };
    let reads = 0;
    let finishOld;
    window.fetch = url => {
      if (url !== '/api/supply/baskets') throw new Error('В фикстуре неожиданный запрос: ' + url);
      reads++;
      if (reads === 1) {
        return new Promise(resolve => {
          finishOld = () => resolve(Response.json({ items: [submitted, other] }));
        });
      }
      return Promise.resolve(Response.json({ items: [other] }));
    };
    const { mountSharedBaskets } = await import('/app/sections/request-baskets.js');
    const view = mountSharedBaskets();
    document.body.append(view.el);
    const old = view.reload();
    const latest = view.reload();
    const overlappingReads = reads;
    if (reads < 2) finishOld();
    await latest;
    const displayed = () => Array.from(view.el.querySelectorAll('[data-supply-basket]'),
      card => [card.querySelector('.t-title').textContent, card.querySelector('.t-meta').textContent].join(' · '));
    const beforeLateReply = displayed();
    if (reads === 2) finishOld();
    await old;
    return { overlappingReads, beforeLateReply, afterLateReply: displayed() };
  });
  assert.equal(result.overlappingReads, 2);
  assert.deepEqual(result.beforeLateReply, ['Корзина · №KEEP00 · Позиций: 0']);
  assert.deepEqual(result.afterLateReply, result.beforeLateReply);
});
