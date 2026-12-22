import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

async function fixture(t) {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1152, height: 760 }, deviceScaleFactor: 1.25, serviceWorkers: 'block' });
  const base = 'http://synthetic.invalid';
  const assets = new URL('../../', import.meta.url);
  page.setDefaultTimeout(5000);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `
      <!doctype html><meta charset="utf-8"><link href="/ui/kit/offer-editor.css" rel="stylesheet">
      <style>* { box-sizing: border-box } .offer-stage { height: 540px; width: 940px }
        .offer-sheet { height: 1052.5px; --offer-paper-width: 743.75px }</style>
      <div class="offer-editor"><main class="offer-stage"><div class="offer-sheet"><div class="offer-sheet-tools"></div></div></main></div>` });
    const body = await readFile(new URL(url.pathname.slice(1), assets));
    return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body });
  });
  await page.goto(base);
  await page.evaluate(async () => {
    const { offerSurface } = await import('/sections/offers/editor-surface.js');
    window.drops = [];
    const surface = offerSurface({ select() {}, busy: () => window.busy, field: () => null, drag: data => window.drops.push(data) });
    const rows = Array.from({ length: 10 }, (_, row) => ({ key: 'row', row, x: 50, y: 80 + row * 64, w: 500, h: 64 }));
    surface.mount(document.querySelector('.offer-sheet-tools'), { width: 595, height: 842 }, rows);
  });
  return page;
}

async function start(page) {
  await page.locator('[data-area="row/0"]').click();
  const box = await page.locator('[data-mode=move]').boundingBox();
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 55, y + 128);
}

test('C366 · перетаскивание на листе 125 % учитывает прокрутку под неподвижной мышью', async t => {
  const page = await fixture(t);
  await start(page);
  const ghost = page.locator('.offer-ghost');
  const before = await ghost.boundingBox();
  await page.mouse.wheel(0, 160);
  await page.waitForFunction(() => document.querySelector('.offer-stage').scrollTop === 160);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.ok(Math.abs((await ghost.boundingBox()).y - before.y) < 1);
  await page.mouse.up();
  const drops = await page.evaluate(() => window.drops);
  assert.equal(drops.length, 1);
  assert.equal(drops[0].target.row, 3);
  assert.equal(drops[0].below, true);
  assert.ok(Math.abs(drops[0].dy - 288 / 1.25) < 0.1);
  assert.equal(await ghost.count(), 0);
});

test('C366 · прерванный жест не меняет порядок строк и не оставляет рамку', async t => {
  const page = await fixture(t);
  for (const reason of ['cancel', 'removed', 'busy']) {
    await start(page);
    await page.evaluate(reason => {
      const control = document.querySelector('[data-mode=move]');
      if (reason === 'cancel') control.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
      if (reason === 'removed') control.remove();
      if (reason === 'busy') window.busy = true;
    }, reason);
    if (reason !== 'busy') await page.locator('.offer-ghost').waitFor({ state: 'detached' });
    await page.mouse.up();
    assert.equal(await page.locator('.offer-ghost').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.drops), []);
  }
});
