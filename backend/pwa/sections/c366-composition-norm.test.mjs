import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 · сводка часов отличает ноль от пропущенной нормы', async t => {
  const root = new URL('../', import.meta.url);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://norm.test') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (!url.pathname.endsWith('.js')) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(url.pathname.slice(1), root)) });
  });
  await page.goto('https://norm.test/');
  const values = [[], [null, null], [0, 0], [0, null], [1.5, 0], [1.5, null], [1.5, 2]];
  const summaries = await page.evaluate(async cases => {
    const { compositionEditor } = await import('/sections/work-composition.js');
    const types = [{ value: '1', label: 'Резка' }, { value: '2', label: 'Сварка' }];
    return cases.map(hours => {
      const steps = hours.map((h, i) => ({ workTypeId: types[i].value, hours: h, partRowId: 'p' }));
      const parts = steps.length ? [{ id: 'p', name: 'Опора', qty: 3 }] : [];
      const ed = compositionEditor({ parts, steps, types, canEdit: false, showUnits: true });
      document.body.append(ed.el);
      return ed.el.firstElementChild.querySelector('span.muted').textContent;
    });
  }, values);
  await page.evaluate(async () => {
    const { compositionEditor } = await import('/sections/work-composition.js');
    const edit = compositionEditor({
      parts: [{ id: 'p', name: 'Опора', qty: 3 }],
      types: [{ value: '1', label: 'Резка' }, { value: '2', label: 'Сварка' }],
      steps: [{ workTypeId: '1', partRowId: 'p', hours: 1.5 }, { workTypeId: '2', partRowId: 'p', hours: null }],
    });
    window.edit = edit;
    document.body.replaceChildren(edit.el);
  });
  const input = page.locator('tbody tr').filter({ hasText: 'Сварка' }).locator('input').first();
  const summary = page.locator('body > :first-child > :first-child span.muted').first();
  const edited = [];
  for (const value of ['0', '', '2']) {
    await input.fill(value, { timeout: 2500 });
    edited.push(await summary.textContent());
  }
  const replaced = await page.evaluate(() => {
    const data = JSON.parse(window.edit.value);
    data.steps[1].hours = null;
    return [data.steps, data.steps.slice(0, 1), []].map(steps => {
      window.edit.setData({ parts: data.parts, steps });
      return window.edit.el.firstElementChild.querySelector('span.muted').textContent;
    });
  });
  const empty = 'Часы не заданы', partial = ' · неполная норма';
  const zero = 'Часов на одно изделие: 0', cut = 'Часов на одно изделие: 4,5', full = 'Часов на одно изделие: 10,5';
  assert.deepEqual(errors, []);
  assert.deepEqual({ summaries, edited, replaced }, {
    summaries: [empty, empty, zero, zero + partial, cut, cut + partial, full],
    edited: [cut, cut + partial, full],
    replaced: [cut + partial, cut, empty],
  });
});
