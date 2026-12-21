import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('Контраст текста на поверхностях, кнопках и цветных метках во всех темах', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const content = await readFile(new URL('../ui/tokens.css', import.meta.url), 'utf8');
  await page.addStyleTag({ content });
  const failures = await page.evaluate(() => {
    const root = document.documentElement;
    root.dataset.workplaceTheme = '';
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const errors = [];
    // Canvas накладывает полупрозрачную подложку на поверхность выбранной темы.
    function luminance(...layers) {
      ctx.clearRect(0, 0, 1, 1);
      for (const token of layers) {
        const color = getComputedStyle(root).getPropertyValue('--' + token).trim();
        if (!CSS.supports('color', color)) throw Error(token);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
      }
      const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), x => x / 255)
        .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    }
    for (const theme of ['light', 'soft', 'dark']) {
      root.dataset.theme = theme;
      function pair(text, background) {
        const a = luminance('surface', background);
        const b = luminance('surface', background, text);
        const contrast = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        if (contrast < 4.5) errors.push({ theme, text, background, contrast });
      }
      for (const key of ['heading', 'text', 'muted', 'link', 'gold-deep']) {
        for (const surface of ['surface', 'surface-2', 'surface-3']) pair(key, surface);
      }
      for (const key of ['ok', 'warn', 'info', 'danger', 'violet', 'sec-orders', 'sec-stock', 'sec-supply', 'sec-money', 'sec-products']) pair(key, key + '-soft');
      for (let i = 1; i <= 12; i++) pair('oc-' + i, 'oc-' + i + '-soft');
      for (let i = 1; i <= 7; i++) pair('on-wt', 'wt-' + i);
      pair('on-primary', 'primary');
      pair('on-primary', 'primary-hover');
      pair('side-text', 'side');
      pair('side-text-hi', 'side-2');
      pair('side-head', 'side');
    }
    return errors;
  });
  assert.deepEqual(failures, []);
});
