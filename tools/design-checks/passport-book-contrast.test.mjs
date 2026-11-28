import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findBrowser } from '../browser-path.mjs';

const browserPath = findBrowser();
const require = createRequire(import.meta.url);
const appStyles = new URL('../../backend/pwa/ui/', import.meta.url);

test('C142: заголовки таблиц на листе паспорта читаются при любой теме приложения', { skip: !browserPath }, async () => {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent(`<!doctype html><html lang="ru"><head><title>Учебный паспорт</title></head><body><main>
      <section class="bk-page" style="width: 550px">
        <div class="bk-body"><table class="list k-table k-static"><thead><tr><th scope="col">Состав изделия</th></tr></thead>
          <tbody><tr><td>Рама</td></tr></tbody></table></div>
      </section>
      <table class="list k-static" id="app-table"><thead><tr><th scope="col">Продукция</th></tr></thead></table>
    </main></body></html>`);
    for (const css of ['tokens.css', 'base.css', 'list.css', 'kit/kit.css']) {
      await page.addStyleTag({ path: fileURLToPath(new URL(css, appStyles)) });
    }
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    let paperColors;
    const appBackgrounds = [];
    for (const theme of ['light', 'soft', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const colors = await page.locator('.bk-page th').evaluate(cell => {
        const style = getComputedStyle(cell);
        return [style.color, style.backgroundColor];
      });
      const failures = await page.evaluate(async () => (await window.axe.run(document.querySelector('.bk-page'),
        { runOnly: ['color-contrast'] })).violations.map(rule => rule.nodes.map(node => node.failureSummary)));
      assert.deepEqual(failures, [], theme);
      paperColors ??= colors;
      assert.deepEqual(colors, paperColors, theme);
      appBackgrounds.push(await page.locator('#app-table th').evaluate(cell => getComputedStyle(cell).backgroundColor));
    }
    assert.equal(new Set(appBackgrounds).size, 3);
  } finally { await browser.close(); }
});
