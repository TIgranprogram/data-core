import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../tools/browser-path.mjs';
import { areaStatusFixture } from './area-status-git.fixture.mjs';

test('владелец открывает направление в плане, обновляет статус и возвращается в раздел', async t => {
  const { pult, write } = areaStatusFixture(t);
  const file = 'starozhil/PLAN.md';
  const sample = [
    '## Работа приложения', '### Ежедневные сценарии сотрудников',
    '- [~] **ЗА-5** · После частичной приёмки сохранить исходное количество заказа · Снабжение · M · P2 · В работе · [Источник](../docs/TASKS.md)',
    '## Данные и восстановление', '### Резервные копии, восстановление и откат',
    '- [ ] **C068-13** · Восстановить независимую копию и проверить повторное открытие заказа · Координатор · L · P1 · Готово к работе',
  ].join('\n');
  write(file, sample);
  const port = await pult.listen(0);
  const origin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const unexpected = [];
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === 'GET') {
      if (url.pathname === '/api/ai') return route.fulfill({ json: {} });
      return route.continue();
    }
    unexpected.push(request.method() + ' ' + url.pathname);
    return route.abort();
  });
  page.setDefaultTimeout(7000);
  await page.goto(origin);
  await page.getByRole('button', { name: /План проекта/ }).click();
  const group = page.locator('summary', { hasText: 'Работа приложения' });
  await group.focus();
  await page.keyboard.press('Enter');
  const row = page.locator('[data-task-id="ЗА-5"]');
  await row.getByText(/в работе · Снабжение/).waitFor();
  const evidence = process.env.PULT_PROJECT_PLAN_EVIDENCE;
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  for (const [width, theme] of [[1440, 'light'], [1024, 'dark']]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    assert.ok(await row.isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    if (evidence) await page.screenshot({ path: path.join(evidence, `plan-${theme}-${width}.png`), animations: 'disabled' });
  }
  write(file, sample.replace('[~]', '[x]').replace('В работе', 'Принято'));
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await row.getByText(/принято · Снабжение/).waitFor();
  await page.reload();
  await group.click();
  await row.getByText(/принято · Снабжение/).waitFor();
  assert.equal(await row.count(), 1);
  await page.getByRole('button', { name: /Что делать сейчас/ }).click();
  assert.equal(await row.count(), 0);
  assert.deepEqual(unexpected, []);
});
