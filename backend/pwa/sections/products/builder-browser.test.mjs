import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const origin = 'http://localhost:4344', app = new URL('../../', import.meta.url);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const oid = value => String(value).padStart(24, '0');
const id = oid(1), variantId = oid(2);
const product = { id, name: 'Скамья учебная со спинкой', sku: 'СК-100', status: 'draft', unit: 'шт', composition: [], usesBuilder: true };
const variant = { ...product, id: variantId, sku: 'СК-100.1', name: 'Вариант скамьи' };
const parts = [{ id: oid(11), name: 'Сиденье' }, { id: oid(12), name: 'Спинка' }];
const catalog = [
  { id: oid(21), article: 'М-01', name: 'Основание сварное с усиленной опорой и антикоррозионным покрытием для эксплуатации на открытом воздухе', unit: 'шт' },
  { id: oid(22), article: 'М-02', name: 'Опора синяя', unit: 'шт' },
  { id: oid(23), article: 'Б-01', name: 'Болт М8 × 60', unit: 'шт', materialKind: 'fastener' },
  { id: oid(24), article: 'Б-02', name: 'Болт М8 × 80', unit: 'шт', materialKind: 'fastener' },
  { id: oid(25), article: 'Д-01', name: 'Ножка', unit: 'шт', materialKind: 'part' },
  { id: oid(26), article: 'Т-01', name: 'Труба', unit: 'м', materialKind: 'raw' },
  { id: oid(27), article: 'П-01', name: 'Краска', unit: 'л', materialKind: 'purchased' },
];
const item = refId => ({ ...catalog.find(c => c.id === refId), refId });
const source = [
  { key: 'a', partId: oid(11), lineType: 'module', refId: oid(21), quantity: 1, alternatives: [{ refId: oid(22) }] },
  { key: 'b', partId: oid(11), lineType: 'material', refId: oid(23), quantity: 24, alternatives: [] },
  { key: 'c', partId: oid(12), lineType: 'material', refId: oid(23), quantity: 4, alternatives: [] },
];
const folder = process.env.C344_EVIDENCE;
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, readOnly = false, extraParts = []) {
  const page = await browser.newPage({ viewport: { width: theme === 'dark' ? 1024 : 1440, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  const user = { id: oid(9), role: readOnly ? 'user' : 'manager', sections: ['products', 'parts', 'stock', 'modules'] };
  await page.addInitScript(({ user, theme, narrow }) => {
    if (narrow) localStorage.setItem('dc-ui-' + user.id, JSON.stringify({ detailW: 420 }));
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
  }, { user, theme, narrow: theme === 'light' && extraParts.length > 0 });
  const errors = [], writes = [], reads = [], state = { version: 'v1', rows: source, parts: [...parts, ...extraParts], fail: false };
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c344' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream',
        body: await readFile(new URL(file, app)) }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; return route.fulfill({ status: 404 }); }
    }
    const send = json => route.fulfill({ json });
    if (path === '/api/showcase/' + oid(50) + '/builder') {
      return send({ id: oid(50), name: writes.at(-1).name, version: 'v1', canEdit: true, canSelect: true, parts: [], rows: [], options: [] });
    }
    if (path.endsWith('/builder')) {
      if (req.method() === 'PUT') {
        const body = req.postDataJSON();
        writes.push(body);
        if (state.fail) return route.fulfill({ status: state.fail, json: { message: state.fail === 403 ? 'Нет права на запись' : 'Состав изменён другим сотрудником' } });
        Object.assign(state, body, { version: 'v2' });
      } else reads.push(path);
      return send({ ...product, version: state.version, parts: state.parts, canEdit: !readOnly, canSelect: !readOnly,
        options: [{ id: 'cat:1', name: 'Метизы', source: 'Категория склада' }],
        rows: state.rows.map(r => ({ ...item(r.refId), ...r, alternatives: r.alternatives.map(a => item(a.refId)) })) });
    }
    if (path.endsWith('/builder/variant')) { writes.push(req.postDataJSON()); return send({ ...variant, repeated: false }); }
    if (path === '/api/showcase/' + id) return send({ ...product, ...(theme === 'dark' ? { photo: { url: '/app/icon.svg' } } : {}) });
    if (path === '/api/showcase/' + variantId) return send(variant);
    if (path === '/api/showcase' && req.method() === 'POST') {
      writes.push(req.postDataJSON());
      return send({ ...writes.at(-1), id: oid(50) });
    }
    if (path === '/api/showcase/' + oid(50)) return send({ ...writes.at(-1), id: oid(50), composition: [] });
    if (path === '/api/showcase') return send({ items: [product, variant], total: 2, counts: { all: 2 } });
    if (path === '/api/dicts/productSections') return send({ items: [{ id: oid(53), name: 'Спортивное оборудование' }] });
    if (path === '/api/showcase/groups') return send([]);
    if (path === '/api/categories') return send([{ id: oid(31), name: 'Основная' }]);
    if (path === '/api/modules') {
      if (req.method() === 'POST') { writes.push(req.postDataJSON()); return send({ ...writes.at(-1), id: oid(41) }); }
      return send(catalog.slice(0, 2));
    }
    if (path === '/api/modules/' + oid(21) + '/composition') return send([{ lineType: 'material', refId: oid(25), quantity: 3 }]);
    if (path === '/api/materials') {
      if (req.method() === 'POST') { writes.push(req.postDataJSON()); return send({ ...writes.at(-1), id: oid(40) }); }
      const q = url.searchParams.get('search') || '';
      const items = catalog.slice(2).filter(r => (r.name + ' ' + r.article).includes(q));
      return send({ items, total: items.length });
    }
    if (path === '/api/showcase/form-values') return send({ sections: [], groups: [], series: [], colors: [], sizes: [], units: [], ral: [] });
    return send({ items: [], total: 0 });
  });
  const panel = page.locator('aside.drawer:visible');
  const btn = name => panel.getByRole('button', { name, exact: true });
  const click = name => btn(name).first().click();
  const tab = name => panel.getByRole('tab', { name }).click();
  const snap = async name => {
    if (!folder) return;
    await mkdir(folder, { recursive: true });
    const data = await panel.evaluate(p => ({ width: p.clientWidth, overflow: p.scrollWidth > p.clientWidth + 2,
      theme: document.documentElement.dataset.theme, height: p.clientHeight,
      controls: [...p.querySelectorAll('button,input,select')].filter(e => e.getClientRects().length)
        .map(e => ({ name: e.textContent || e.ariaLabel, x: e.getBoundingClientRect().x, right: e.getBoundingClientRect().right,
          scrollTab: e.matches('[role=tab][aria-selected=false]') && e.parentElement.classList.contains('k-tabs-scroll') })) }));
    if (theme === 'dark' && name === 'edit') {
      const img = panel.getByRole('button', { name: 'Открыть фото крупно' }).locator('img');
      assert.ok(await img.evaluate(async e => { await e.decode(); return e.naturalWidth > 0; }));
      await page.addScriptTag({ content: await readFile(new URL('../../../../tools/design-checks/node_modules/axe-core/axe.min.js', import.meta.url), 'utf8') });
      const audit = await panel.evaluate(async p => {
        const { violations, incomplete } = await window.axe.run(p);
        return { violations, incomplete };
      });
      await writeFile(join(folder, 'axe.json'), JSON.stringify(audit, null, 2));
    }
    const prefix = join(folder, theme + '-' + name);
    await writeFile(prefix + '.json', JSON.stringify(data, null, 2));
    await page.screenshot({ path: prefix + '.png', animations: 'disabled' });
    assert.ok(!data.overflow && data.controls.every(c => c.scrollTab || (c.x >= 0 && c.right <= page.viewportSize().width + 1)));
  };
  await page.goto(origin + '/app/#products?open=' + id);
  await btn('Конструктор').waitFor();
  if (!extraParts.length) await snap('entry');
  await click('Конструктор');
  await panel.getByText('Итого по позициям').waitFor();
  return { page, panel, btn, click, tab, state, snap, reads, writes, errors };
}

for (const theme of ['light', 'dark']) test('C344 · ' + theme + ' · режимы, раскрытие и вариант', async t => {
  const { page, panel, btn, click, snap, reads, writes, errors } = await fixture(t, theme);
  assert.equal(reads.length, 1);
  assert.equal(await btn('Сохранить состав').isDisabled(), true);
  await panel.getByText('28 шт', { exact: true }).waitFor();
  await snap('edit');
  await btn('Изменить').first().press('Enter');
  assert.ok(await btn('Свернуть').evaluate(e => document.activeElement === e));
  await snap('details');
  await click('Свернуть');
  await click('Состав модуля');
  await panel.getByText(/Ножка/).waitFor();
  await click('К конструктору');
  await btn('Выбор').press('Enter');
  assert.ok(await btn('Выбор').evaluate(e => document.activeElement === e));
  await panel.getByText(/Фиксировано/).waitFor();
  const choice = panel.getByRole('combobox', { name: 'Исполнение' });
  await choice.fill('синяя');
  await choice.press('ArrowDown');
  await choice.press('Enter');
  assert.ok(await choice.evaluate(e => document.activeElement === e));
  await snap('choice');
  await click('Сбросить выбор');
  assert.equal(await btn('Сохранить вариант').isDisabled(), true);
  await choice.fill('синяя');
  await choice.press('ArrowDown');
  await choice.press('Enter');
  await click('Сохранить вариант');
  await page.waitForURL('**/*' + variantId + '*');
  await panel.getByText('Вариант скамьи', { exact: false }).first().waitFor();
  assert.deepEqual(writes, [{ version: 'v1', choices: [{ key: 'a', refId: oid(22) }] }]);
  assert.deepEqual(errors, []);
});

test('C344 · создание, перенос, итоги, конфликт, сохранение и повторное открытие', async t => {
  const { page, panel, btn, click, tab, state, snap, reads, writes, errors } = await fixture(t, 'light');
  const dialog = page.locator('.modal');
  const submit = () => dialog.getByRole('button', { name: 'Добавить' }).click();
  await click('+ Часть');
  await submit();
  await dialog.getByText('Выберите часть из списка').waitFor();
  await dialog.getByRole('button', { name: 'Новая часть' }).click();
  await dialog.getByLabel('Название части').fill('  мЕТИЗЫ  ');
  await submit();
  await dialog.getByText(/Такая часть уже есть/).waitFor();
  await dialog.getByRole('button', { name: 'Из списка' }).click();
  await dialog.getByRole('combobox').click();
  await dialog.getByRole('option', { name: /Метизы/ }).click();
  await submit();
  await click('+ Добавить позицию');
  await tab('Метизы');
  const search = panel.getByLabel('Найти позицию');
  await search.fill('Б-01');
  await panel.getByText('Болт М8 × 60', { exact: true }).waitFor();
  await snap('catalog');
  await click('Добавить');
  const input = panel.getByLabel('Количество, шт', { exact: true }).first();
  await input.fill('0');
  assert.equal(await btn('Сохранить состав').isDisabled(), true);
  await input.fill('0,125001');
  await panel.getByText('28,125001 шт').waitFor();
  await click('Выбор');
  assert.equal(await btn('Создание').getAttribute('aria-pressed'), 'true');
  await click('Изменить');
  await click('+ Разрешить замену');
  await panel.getByText('Болт М8 × 80').waitFor();
  await panel.locator('[data-k="row"]').filter({ hasText: 'Болт М8 × 80' }).getByRole('button').click();
  await click('+ Часть');
  await dialog.getByLabel('Название части').fill('Новая часть');
  await submit();
  await tab(/Сиденье/);
  await click('Изменить');
  await panel.getByLabel('Перенести в часть', { exact: true }).selectOption({ label: 'Новая часть' });
  assert.equal(await panel.getByRole('tab', { name: /Новая часть/ }).getAttribute('aria-selected'), 'true');
  assert.ok(await panel.getByRole('tab', { name: /Новая часть/ }).evaluate(e => document.activeElement === e));
  await tab(/Метизы/);
  state.fail = 409;
  await click('Сохранить состав');
  await panel.getByRole('alert').first().waitFor();
  assert.equal(await input.inputValue(), '0,125001');
  await snap('conflict');
  state.fail = 403;
  await click('Сохранить состав');
  await panel.getByRole('alert').first().waitFor();
  assert.equal(await input.inputValue(), '0,125001');
  state.fail = false;
  await click('Сохранить состав');
  await click('Конструктор');
  await tab(/Метизы/);
  assert.equal(await input.inputValue(), '0.125001');
  assert.equal(reads.length, 2);
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[2], writes[0]);
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(writes[1].parts[2].optionId, 'cat:1');
  assert.equal(writes[1].rows[0].partId, writes[1].parts[3].id);
  assert.deepEqual(writes[1].rows.slice(1, 3), source.slice(1));
  assert.deepEqual(writes[1].rows[3].alternatives, [{ refId: oid(24) }]);
  assert.deepEqual(errors, []);
});

test('C344 · просмотр без записи, только разрешённые замены', async t => {
  const { panel, btn, click, writes, errors } = await fixture(t, 'soft', true);
  assert.equal(await btn('Создание').count(), 0);
  assert.equal(await btn('Сохранить вариант').count(), 0);
  assert.equal(await btn('+ Добавить позицию').count(), 0);
  const choice = panel.getByRole('combobox', { name: 'Исполнение' });
  await choice.click();
  assert.equal(await panel.getByRole('option').count(), 2);
  await panel.getByRole('option', { name: /синяя/ }).click();
  await click('Сбросить выбор');
  await click('Закрыть');
  await btn('Конструктор').waitFor();
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('C344 · создание детали с проверкой артикула и отмена связи', async t => {
  const { page, panel, click, tab, snap, writes, errors } = await fixture(t, 'dark');
  await click('+ Добавить позицию');
  await tab('Деталь');
  await click('+ Создать в каталоге');
  const labels = panel.locator('label');
  await labels.filter({ hasText: 'Название' }).locator('input').fill('Крепление сиденья');
  const code = labels.filter({ hasText: 'Обозначение' }).locator('input');
  await code.fill('Д-01');
  await click('Создать и добавить');
  await panel.getByText(/В каталоге уже есть/).waitFor();
  assert.deepEqual(writes, []);
  await code.fill('Д-02');
  await click('Создать и добавить');
  await panel.getByText('Крепление сиденья').first().waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].materialKind, 'part');
  await snap('created');
  await panel.locator('[data-k="row"]').filter({ hasText: 'Крепление сиденья' }).getByRole('button', { name: 'Изменить' }).click();
  await click('Убрать из части');
  await page.locator('.modal').getByRole('button', { name: 'Убрать' }).click();
  assert.equal(await panel.getByText('Крепление сиденья').count(), 0);
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
});

test('C344 · отмена шага, удаление пустой части, скрыт прежний редактор', async t => {
  const { page, panel, btn, click, tab, writes, errors } = await fixture(t, 'soft');
  const input = panel.getByLabel('Количество, шт', { exact: true }).first();
  await input.fill('17');
  await click('Отменить шаг');
  assert.equal(await input.inputValue(), '1');
  assert.equal(await btn('Сохранить состав').isDisabled(), true);
  await click('+ Часть');
  await page.locator('.modal').getByRole('combobox').click();
  await page.getByRole('option', { name: /Метизы/ }).click();
  await page.locator('.modal').getByRole('button', { name: 'Добавить' }).click();
  await click('Убрать пустую часть');
  await page.locator('.modal').getByRole('button', { name: 'Убрать' }).click();
  assert.equal(await btn('Сохранить состав').isDisabled(), true);
  await click('Отмена');
  await tab(/Состав/);
  await panel.getByText('Состав пока пуст.').waitFor();
  assert.equal(await btn('Изменить состав').count(), 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

for (const kind of ['Модуль', 'Покупное', 'Метизы', 'Изделие']) test('C344 · штатное создание · ' + kind, async t => {
  const { panel, click, tab, writes, errors } = await fixture(t, 'soft');
  await click('+ Добавить позицию');
  await tab(kind);
  await click('+ Создать в каталоге');
  const name = kind + ' для проверки';
  await panel.locator('[name=name]').fill(name);
  if (kind === 'Изделие') {
    await panel.locator('[name=type]').click();
    await panel.getByRole('option', { name: /Спортивное оборудование/ }).click();
  } else {
    await panel.locator('[name=article]').fill('К-01');
    if (kind === 'Модуль') await panel.getByLabel('Категория модуля').selectOption(oid(31));
  }
  await click('Создать и добавить');
  await panel.getByText(name, { exact: true }).first().waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, name);
  if (kind === 'Модуль') assert.equal(writes[0].categoryId, oid(31));
  if (kind === 'Покупное') assert.equal(writes[0].materialKind, 'purchased');
  if (kind === 'Метизы') assert.equal(writes[0].materialKind, 'fastener');
  await click('Сохранить состав');
  await panel.getByRole('button', { name: 'Конструктор' }).waitFor();
  assert.equal(writes[1].rows.at(-1).refId, oid(kind === 'Модуль' ? 41 : kind === 'Изделие' ? 50 : 40));
  assert.deepEqual(errors, []);
});

test('C344 · новое изделие сразу ведёт к пустому конструктору', async t => {
  const { page, panel, click, snap, writes, errors } = await fixture(t, 'soft');
  await click('Отмена');
  await click('Закрыть');
  await page.getByRole('button', { name: /Изделие$/ }).first().click();
  await panel.locator('[name=name]').fill('Изделие для конструктора');
  await panel.locator('[name=type]').click();
  await panel.getByRole('option', { name: /Спортивное оборудование/ }).click();
  await click('Создать');
  await click('Конструктор');
  await panel.getByText('В этой части нет позиций').waitFor();
  await snap('empty');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, 'Изделие для конструктора');
  assert.deepEqual(errors, []);
});

for (const theme of ['light', 'dark']) test('C344 · ' + theme + ' · видимость выбранной части и возврат фокуса', async t => {
  const title = 'Крепёж для задней опоры '.repeat(5).trim();
  const extra = Array.from({ length: 15 }, (_, i) => ({ id: oid(70 + i), name: 'Крепёж ' + (i + 1) }));
  const { page, panel, btn, click, errors, snap } = await fixture(t, theme, false, extra);
  const checkActive = async () => {
    const active = panel.locator('[role=tab][aria-selected=true]');
    assert.ok(await active.evaluate(e => {
      const box = e.getBoundingClientRect(), parent = e.parentElement.getBoundingClientRect();
      return document.activeElement === e && box.left >= parent.left - 1 && box.right <= parent.right + 1;
    }));
  };
  await panel.getByRole('tab', { name: /Крепёж 15/ }).press('Enter');
  await checkActive();
  await btn('+ Часть').press('Enter');
  const dialog = page.locator('.modal');
  await dialog.getByRole('button', { name: 'Новая часть' }).click();
  await dialog.getByLabel('Название части').fill(title);
  await dialog.getByRole('button', { name: 'Добавить' }).press('Enter');
  await checkActive();
  assert.equal(await panel.locator('[role=tab][aria-selected=true]').getAttribute('title'), title);
  await click('+ Добавить позицию');
  await panel.getByLabel('Найти позицию').waitFor();
  await panel.getByRole('tab', { name: 'Метизы' }).press('Enter');
  await checkActive();
  await snap('types');
  await panel.getByLabel('Найти позицию').press('Escape');
  await btn('+ Добавить позицию').waitFor();
  assert.ok(await btn('+ Добавить позицию').evaluate(b => b === document.activeElement));
  await snap('many-parts');
  assert.deepEqual(errors, []);
});
