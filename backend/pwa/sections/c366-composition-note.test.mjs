import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 · примечания двух шагов сохраняются после изменения нормы и добавления работы', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'https://composition.test') return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (!pathname.endsWith('.js')) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(new URL('..' + pathname, import.meta.url)) });
  });
  await page.goto('https://composition.test/');
  const order = await page.evaluate(async () => {
    const { compositionEditor } = await import('/sections/work-composition.js');
    const types = ['Резка', 'Сварка', 'Сборка', 'Отгрузка'].map((label, i) => ({ value: String(i + 1), label }));
    const steps = types.slice(0, 3).map(({ value }, i) => ({
      workTypeId: value, hours: [1.5, 2, 0][i], note: ['Лицевая сторона', 'Прерывистый шов', null][i],
      lineId: ['a', 'b', null][i],
    }));
    const plan = compositionEditor({ steps, types, canEditHours: false });
    window.editor = compositionEditor({ steps, types, productRoute: true });
    document.body.append(window.editor.el);
    return JSON.parse(plan.value).steps;
  });
  await page.locator('table input').first().fill('3,5');
  await page.getByText('Отгрузка', { exact: true }).first().click();
  const { saved, reopened } = await page.evaluate(() => {
    const saved = JSON.parse(window.editor.value);
    window.editor.setData(saved);
    return { saved: saved.steps, reopened: JSON.parse(window.editor.value).steps };
  });
  const notes = ['Лицевая сторона', 'Прерывистый шов', null];
  assert.deepEqual(order.map(s => s.note ?? null), notes);
  assert.ok(order.every(s => !Object.hasOwn(s, 'lineId')), 'План позиции не принимает lineId шага');
  for (const steps of [saved, reopened]) {
    assert.deepEqual(steps.map(s => s.workTypeId), ['1', '2', '3', '4']);
    assert.deepEqual(steps.map(s => s.hours), [3.5, 2, 0, null]);
    assert.deepEqual(steps.map(s => s.note ?? null), [...notes, null]);
    assert.deepEqual(steps.map(s => s.lineId ?? null), ['a', 'b', null, null]);
  }
});
