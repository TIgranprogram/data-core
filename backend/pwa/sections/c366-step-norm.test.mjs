import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

test('C366 · норма и исполнитель в карточке операции', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  const people = [{ id: 'p', name: 'Тестовый сотрудник' }];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://operation.test' || route.request().method() !== 'GET') return route.abort();
    const path = url.pathname;
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (path.endsWith('/people')) return route.fulfill({ json: { items: people } });
    if (path.endsWith('/history')) return route.fulfill({ json: { items: [] } });
    if (!path.endsWith('.js')) return route.abort();
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('..' + path.slice(4), import.meta.url)) });
  });
  await page.goto('https://operation.test/app/');
  for (const locked of [false, true]) {
    const mode = locked ? 'заблокирован' : 'редактируется';
    await t.test(mode, async () => {
      const shown = [];
      for (const [i, hoursPerUnit] of [null, 0, 1.5].entries()) {
        const bar = {
          planId: 'plan', stepId: 'step' + Number(locked) + i, incomeId: 'line', title: 'Стойка', orderNo: 'ТЕСТ',
          workTypeId: 'cut', workTypeName: 'Резка', assigneeId: i === 2 ? 'p' : null,
          hoursPerUnit, locked, hours: 9, start: '2026-12-22', end: '2026-12-23', rev: 1,
        };
        await page.evaluate(async ({ bar, people }) => {
          const { session } = await import('/app/core/api.js');
          session.user = { role: 'manager', canMoney: true };
          const { rememberStep } = await import('/app/sections/work-schedule-shared.js');
          const { wsStep } = await import('/app/sections/work-schedule-step.js');
          const { openCard } = await import('/app/ui/kit/card.js');
          rememberStep(bar, people);
          window.panel = openCard(wsStep, { id: bar.stepId }, { close() {}, changed() {} });
        }, { bar, people });
        await page.getByText('Переносов пока нет.').first().waitFor({ state: 'attached', timeout: 15000 });
        const text = await page.locator('.drawer').innerText();
        const person = i === 2 ? people[0].name : 'Не назначен';
        if (locked) {
          assert.ok(text.includes(person));
          assert.doesNotMatch(text, /Принять как норму/);
        } else assert.equal(await page.locator('select').first().evaluate(s => s.selectedOptions[0].textContent), person);
        shown.push(text.match(/Часов на 1 шт[.]:?\s*(—|\d+(?:[.,]\d+)?)/)?.[1]);
        await page.evaluate(() => window.panel.close());
      }
      assert.deepEqual(shown, ['—', '0', '1,5']);
    });
  }
  assert.deepEqual(errors, []);
});
