import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from '../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../tools/browser-path.mjs';
import * as catalog from '../catalog.mjs';
import { areaStatusFixture } from './area-status-git.fixture.mjs';

async function headerGeometry(page, width, theme) {
  const problems = await page.locator('.top').evaluate(header => {
    const blocks = [...header.querySelectorAll('.brand, #pills > *, #aiLive > *, #pultVer, #refresh')];
    const rows = blocks.map(node => ({ node, rect: node.getBoundingClientRect() })).filter(({ rect }) => rect.width && rect.height);
    const bounds = header.getBoundingClientRect();
    const problems = [];
    const contains = (container, child) => child.left >= container.left - 1 && child.right <= container.right + 1
      && child.top >= container.top - 1 && child.bottom <= container.bottom + 1;
    for (const [index, { node, rect }] of rows.entries()) {
      if (!contains(bounds, rect)) problems.push(`За пределами шапки: ${node.textContent}`);
      const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (text.nextNode()) {
        if (!text.currentNode.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(text.currentNode);
        const segments = [...range.getClientRects()];
        if (!segments.length || segments.some(segment => !contains(rect, segment))) problems.push(`Текст не помещается: ${text.currentNode.textContent}`);
      }
      for (const other of rows.slice(index + 1)) {
        if (Math.min(rect.right, other.rect.right) - Math.max(rect.left, other.rect.left) > 1
            && Math.min(rect.bottom, other.rect.bottom) - Math.max(rect.top, other.rect.top) > 1) {
          problems.push(`Пересечение: ${node.textContent} / ${other.node.textContent}`);
        }
      }
    }
    return problems;
  });
  assert.deepEqual(problems, [], `шапка ${width}px, ${theme}`);
}

test('Пульт обновляет метки, сохраняет команду, ввод и журнал во время фоновой операции', async t => {
  const { pult } = areaStatusFixture(t);
  const port = await pult.listen(0);
  const origin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  page.setDefaultTimeout(7500);
  const errors = [], unexpected = [];
  page.on('pageerror', error => errors.push(error.message));
  let state = 'empty', runs = {}, ahead = null, behind = null, fail = false, auto = false, schedulerResult = null;
  let diskChanged = true, catalogBad = false;
  const at = Date.now();
  const jobs = [
    { id: 'one', title: 'Журнал первой команды', state: 'running', startedAt: at, lines: Array(160).fill('Строка учебного журнала') },
    { id: 'two', title: 'Итог другой команды', state: 'ok', startedAt: at, lines: ['Отчёт'] },
  ];
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') {
      unexpected.push(request.method() + ' ' + url.pathname);
      return route.abort();
    }
    if (url.pathname === '/api/ai') return route.fulfill({ json: {
      models: [{ id: 'Учебная модель анализа чертежей и документов', status: 'GENERATING' }],
      starozhil: { job: 'Сверка рабочих инструкций и отчётов' }, browsers: 2,
    } });
    if (url.pathname === '/api/catalog') return route.fulfill({ json: {
      groups: catalog.GROUPS, sections: catalog.SECTIONS, switches: [], risks: catalog.RISKS, levels: [], problems: [],
      commands: catalog.COMMANDS.map(({ run, ...cmd }) => ({ ...cmd, blocked: [], kind: 'job', params: cmd.params || [] })),
    } });
    if (url.pathname === '/api/jobs') return route.fulfill({ json: { items: jobs } });
    if (url.pathname === '/api/status') return fail ? route.fulfill({ status: 500, json: { error: 'Учебный сбой' } })
      : route.fulfill({ json: {
        gateFiles: [], branch: 'учебная', activeJobs: 1, docker: false, advice: { items: [] }, runs, ahead, behind,
        tester: { state, active: ['running', 'stopping'].includes(state), busy: ['running', 'stopping'].includes(state) },
        pult: {
          current: !diskChanged && !catalogBad, catalogOk: !catalogBad,
          disk: diskChanged ? 'новая' : 'прежняя', stamp: 'прежняя',
        },
      } });
    if (url.pathname === '/api/schedule') return route.fulfill({ json: {
      kinds: { daily: 'Каждый день' }, weekdays: [],
      items: [{ id: 'day-errors', section: 'day', title: 'Проверка ошибок', hint: 'Учебное расписание',
        kind: 'daily', time: '18:00', blocked: [], enabled: auto, text: 'Каждый день 18:00',
        next: auto ? at : null, last: schedulerResult }],
    } });
    return route.continue();
  });
  const tick = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const select = page.locator('[data-id="day-errors"] select');
  const search = page.getByRole('searchbox');
  const command = page.locator('[data-id="day-errors"]');
  const log = page.locator('#out');
  await page.goto(origin);
  await page.getByText('учебная: сравнение Git недоступно', { exact: true }).waitFor();
  assert.ok(await page.getByText('Пульт · обновится после текущего запуска').isVisible());
  await page.getByRole('button', { name: 'Журнал первой команды', exact: true }).click();
  await log.evaluate(node => { node.scrollTop = 90; });
  await page.getByRole('button', { name: /Все кнопки/ }).click();
  await search.fill('ошибки');
  await select.waitFor();
  const selected = (await select.locator('option').allTextContents()).at(-1);
  await select.selectOption({ label: selected });
  await select.focus();
  await select.evaluate(node => { node.dataset.retained = 'yes'; });
  runs = { 'day-errors': { at, code: 1 } };
  ahead = 0; behind = 0; auto = true;
  await tick();
  await command.getByText(/Запуск: .*ошибка/).waitFor();
  await command.getByText(/каждый день 18:00/).waitFor();
  assert.ok(await page.getByText('учебная: совпадает с загруженной копией ветки', { exact: true }).isVisible());
  assert.equal(await select.getAttribute('data-retained'), 'yes');
  assert.equal(await select.locator('option:checked').textContent(), selected);
  assert.equal(await select.evaluate(node => document.activeElement === node), true);
  assert.equal(await search.inputValue(), 'ошибки');
  assert.equal(await log.evaluate(node => node.scrollTop), 90);
  assert.equal(await page.locator('#jobTitle').textContent(), jobs[0].title);
  const evidence = process.env.PULT_C317_EVIDENCE;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: path.join(evidence, 'pult-refresh-light-1440.png'), animations: 'disabled' });
  }
  fail = true;
  await tick();
  await page.getByText('Пульт · нет связи', { exact: true }).waitFor();
  assert.ok(await command.getByText(/Запуск: .*ошибка/).isVisible());
  fail = false;
  runs = { 'day-errors': { at, code: 0 } };
  await tick();
  await page.getByText('Пульт · обновится после текущего запуска').waitFor();
  await command.getByText(/Запуск: .*ошибка/).waitFor({ state: 'hidden' });
  await search.fill('');
  await page.getByRole('button', { name: /ИИ-тестировщик/ }).click();
  const tester = page.locator('.tester-main');
  await tester.getByRole('heading', { name: 'Проверок ещё нет' }).waitFor();
  assert.equal(await tester.getByRole('button', { name: 'Остановить', exact: true }).count(), 0);
  const duration = tester.locator('select');
  await duration.selectOption('15');
  await duration.focus();
  state = 'running';
  await tick();
  await tester.getByRole('heading', { name: 'Проверка работает' }).waitFor();
  const stop = tester.getByRole('button', { name: 'Остановить', exact: true });
  assert.equal(await stop.count(), 1);
  assert.ok(await stop.isEnabled());
  assert.equal(await duration.inputValue(), '15');
  assert.equal(await duration.evaluate(node => document.activeElement === node), true);
  state = 'stopping';
  await tick();
  await tester.getByRole('heading', { name: 'Останавливаем проверку' }).waitFor();
  assert.equal(await stop.count(), 1);
  assert.ok(await stop.isDisabled());
  assert.ok(await stop.evaluate(node => Number(getComputedStyle(node).opacity) < 1));
  assert.equal(await tester.getByRole('button', { name: 'Результаты', exact: true })
    .evaluate(node => getComputedStyle(node).opacity), '1');
  ahead = 123; behind = 456;
  await tick();
  await page.getByText('учебная: локально впереди 123, локально позади 456', { exact: true }).waitFor();
  await page.getByText(/Учебная модель анализа чертежей и документов/).waitFor();
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [1024, 'light'], [1024, 'dark']]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await headerGeometry(page, width, theme);
    if (evidence) await page.locator('.top').screenshot({ path: path.join(evidence, `pult-header-${theme}-${width}.png`), animations: 'disabled' });
    if (evidence && width === 1024) await page.screenshot({ path: path.join(evidence, `tester-stopping-${theme}-1024.png`), animations: 'disabled' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.getByRole('button', { name: /Автозапуск/ }).click();
  const rule = page.locator('[data-rule-id="day-errors"]');
  const time = rule.locator('input[type="time"]');
  await time.focus();
  await time.evaluate(input => { input.value = '19:10'; });
  schedulerResult = { at, code: 1 };
  await tick();
  await rule.getByText(/Прошлый: .*ошибка/).waitFor();
  assert.equal(await time.inputValue(), '19:10');
  assert.equal(await time.evaluate(node => document.activeElement === node), true);
  await time.blur();
  auto = false;
  await tick();
  await rule.getByText('Выключено', { exact: true }).waitFor();
  await page.getByRole('heading', { name: /Автозапуск/ }).waitFor();
  assert.equal(await rule.getByRole('checkbox').isChecked(), false);
  diskChanged = false;
  catalogBad = true;
  await tick();
  await page.getByText('Пульт · каталог требует сверки', { exact: true }).waitFor();
  const notice = page.getByText('Каталог действий не совпадает с текущими файлами проекта.', { exact: true });
  assert.ok(await notice.isVisible());
  assert.equal(await page.getByText(/Попросите Claude|Пульт · не последняя/).count(), 0);
  catalogBad = false;
  await tick();
  await notice.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
});
