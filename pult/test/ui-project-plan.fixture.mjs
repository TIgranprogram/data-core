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
    '- [~] **ЗА-5** · После частичной приёмки сохранить исходное количество заказа (см. C069) · Снабжение · M · P2 · В работе · [Источник](../docs/TASKS.md) · [Архив](../docs/old.md)',
    '## Данные и восстановление', '### Резервные копии, восстановление и откат',
    '- [ ] **C068-13** · Восстановить независимую копию и проверить повторное открытие заказа · Координатор · L · P1 · Готово к работе',
    '- [ ] **C069** · Проверка шага · M · P1 · Готово к работе',
  ].join('\n');
  write(file, sample);
  write('docs/HISTORY.md', '- 2026-12-14 · v2.248 (тег release-v2.248-4f03f79e) · C325–C330. Выпуск\n- 2026-12-14 · v2.250 (тег release-v2.250-e0a6f113) · [C331](crew/C331/doc.md).\n- 19.12.2026 · v2.317 · C062–C065, C068-13, выпуск');
  write('docs/TASKS.md', '# Учебное задание\n<script>window.fixtureInjected = true</script>');
  const port = await pult.listen(0);
  const origin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const unexpected = [];
  let hold = false, fail = false;
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === 'GET') {
      if (url.pathname === '/api/ai') return route.fulfill({ json: {} });
      if (url.pathname === '/api/status' && request.headers()['x-pult-hold']) hold = true;
      if (url.pathname === '/api/project-plan' && fail) return route.fulfill({ status: 500, json: {} });
      return route.continue();
    }
    unexpected.push(request.method() + ' ' + url.pathname);
    return route.abort();
  });
  page.setDefaultTimeout(7000);
  await page.goto(origin);
  await page.getByRole('button', { name: /План проекта/ }).click();
  const { mentions } = await (await fetch(origin + '/api/project-plan', { headers: { 'X-Pult-Token': pult.token } })).json();
  assert.equal(mentions.C325, 'v2.248');
  assert.equal(mentions.C330, 'v2.248');
  assert.equal(mentions.C331, 'v2.250');
  const search = page.getByLabel('Поиск по плану');
  await page.getByText(/Локальный PLAN.md · прочитан/).waitFor();
  await page.locator('.plan-grid').getByRole('button', { name: 'Работа приложения', exact: true }).click();
  await page.getByRole('button', { name: 'Ежедневные сценарии сотрудников · осталось всего · 1' }).click();
  assert.deepEqual(await page.locator('[data-task-id]:visible').evaluateAll(all => all.map(x => x.dataset.taskId)), ['ЗА-5']);
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await page.getByText(/Сверить с журналом выпусков/).waitFor();
  await page.locator('.plan-preview').getByRole('button', { name: 'C069', exact: true }).click();
  assert.deepEqual(await page.locator('[data-task-id]:visible').evaluateAll(all => all.map(x => x.dataset.taskId)), ['C069']);
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await page.locator('.plan-totals button[data-state="в работе"]').click();
  await page.getByText('Показано 1 из 3').waitFor();
  await search.fill('несуществующее');
  await page.getByText('Совпадений нет').waitFor();
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await page.getByLabel('Приоритет', {exact:true}).selectOption('P1');
  await page.locator('[data-task-id="C068-13"]').waitFor();
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click();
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
  const source = row.getByRole('button', { name: 'Источник · ЗА-5', exact: true });
  await source.click();
  const dialog = page.getByRole('dialog', { name: 'ЗА-5 · Источник' });
  await dialog.getByText('docs/TASKS.md', { exact: true }).waitFor();
  assert.match(await dialog.locator('pre').textContent(), /<script>window.fixtureInjected/);
  assert.equal(await page.evaluate(() => window.fixtureInjected), undefined);
  if (evidence) await page.screenshot({ path: path.join(evidence, 'plan-document-dark-1024.png'), animations: 'disabled' });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  for (let i = 0; i < 10 && !hold; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(hold, true);
  write(file, sample.replace('[~]', '[x]').replace('В работе', 'Принято'));
  await page.evaluate(() => document.getElementById('refresh').click());
  await row.getByText(/принято · Снабжение/).waitFor({ state: 'attached' });
  assert.ok(await dialog.isVisible());
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  assert.equal(await source.evaluate(node => node === document.activeElement), true);
  await row.getByText(/принято · Снабжение/).waitFor();
  await row.getByRole('button', { name: 'Архив · ЗА-5' }).click();
  const missing = page.getByRole('dialog', { name: 'ЗА-5 · Архив' });
  await missing.getByText(/перенесён в архив или отсутствует локально/).waitFor();
  await missing.getByRole('button', { name: 'Закрыть' }).click();
  fail = true;
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await page.getByText(/Не удалось прочитать план/).waitFor();
  assert.ok(await source.isVisible());
  fail = false;
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await page.getByText(/Не удалось прочитать план/).waitFor({ state: 'hidden' });
  await page.reload();
  await group.click();
  await row.getByText(/принято · Снабжение/).waitFor();
  assert.equal(await row.count(), 1);
  await page.getByRole('button', { name: /Что делать сейчас/ }).click();
  assert.equal(await row.count(), 0);
  assert.deepEqual(unexpected, []);
});
