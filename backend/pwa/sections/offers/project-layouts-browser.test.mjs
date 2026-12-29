import { gzipSync } from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const base = { layout: 'classic', accent: '#545454', photoSide: 'right', payment: 'Аванс 20%', delivery: 'Со склада',
  warranty: '12 месяцев', details: 'ИНН 123', fontSize: 11 };
const firms = ['Клён', 'Сосна', 'Берёза', 'Ольха'].map((name, i) => ({ id: String(i + 1), name, hasBlank: true }));

const templates = [
  { ...base, layout: 'photo', accent: '#a74524' },
  { ...base, layout: 'compact', photoSide: 'left' },
  base, { ...base, payment: 'После доставки', accent: '#147362' },
];

async function mount(t, companies = [], available = firms) {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  page.setDefaultTimeout(5000);
  const writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (url.origin !== 'http://offers.test') return route.abort();
    if (route.request().method() !== 'GET') { writes.push(path); return route.abort(); }
    if (path === '/api/offers/companies') return route.fulfill({ json: { items: available } });
    if (path.startsWith('/api/offers/projects/templates/')) {
      const version = path.endsWith('/4') ? 3 : 0;
      return route.fulfill({ json: { version, canSave: true, template: templates[Number(path.split('/').pop()) - 1] } });
    }
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="ru"><meta charset="utf-8">' +
      ['tokens','base','form','panels','kit/kit'].map(file => '<link rel="stylesheet" href="ui/' + file + '.css">').join('') + '<main></main>' });
    if (!/^\/app\/[a-zA-Z0-9_./-]+\.(m?js|css)$/.test(path)) return route.abort();
    return route.fulfill({ contentType: path.endsWith('js') ? 'application/javascript' : 'text/css',
      body: await readFile(new URL('../../' + path.slice(5), import.meta.url)) });
  });
  await page.goto('http://offers.test/app/');
  await page.evaluate(async companies => {
    const { projectForm } = await import('./sections/offers/project-form.js');
    window.form = await projectForm({ companies, lines: [], customer: 'Заказчик', version: 5 }, {},
      () => ({ el: document.createElement('div'), refresh() {} }));
    document.querySelector('main').append(window.form.el);
  }, companies);
  t.after(() => { assert.deepEqual(errors, []); assert.deepEqual(writes, []); });
  return { page, read: () => page.evaluate(() => window.form.read().values.companies),
    arrange: page.getByRole('button', { name: 'Расставить разные макеты' }) };
}

test('КП из ТЗ: макет каждой фирмы приходит с сервера даже при версии 0 и не зависит от порядка выбора', async t => {
  const { page, read, arrange } = await mount(t);
  assert.equal(await page.getByText('Выбрать все три фирмы').count(), 0);
  const tag = i => page.getByRole('button', { name: firms[i].name, exact: true });
  for (const order of [[1, 2, 0, 3], [3, 0, 2, 1]]) {
    for (const i of order) await tag(i).click();
    for (const [i, title] of ['Фотолист', 'Письмо', 'Таблица', 'Таблица'].entries()) {
      await page.locator('summary').filter({ hasText: firms[i].name }).filter({ hasText: title }).waitFor();
    }
    const selected = await read();
    assert.equal(selected.length, 4);
    for (const f of selected) assert.deepEqual(f.template, templates[Number(f.companyId) - 1]);
    assert.equal(await arrange.count(), 0);
    for (const i of order) await tag(i).click();
  }
});

test('КП из ТЗ: смена макета обновляет пример номера только у этой фирмы, сохраняет условия и наценки', async t => {
  const companies = firms.slice(0, 2).map((f, index) => ({ companyId: f.id, markupPct: index + 10,
    template: { ...base, payment: 'Оплата ' + f.name } }));
  const { page, read, arrange } = await mount(t, companies);
  assert.equal(await page.evaluate(() => window.form.dirty()), false);
  assert.deepEqual(await read(), companies);
  assert.equal(await arrange.count(), 0);
  await page.locator('summary').filter({ hasText: 'Клён' }).click();
  await page.getByText(/26-0001/).first().waitFor();
  await page.locator('textarea').first().fill('Новая оплата');
  const layout = page.locator('select').first();
  await layout.selectOption('compact');
  await page.getByText(/Исх. № 00001.2026/).waitFor();
  await layout.selectOption('photo');
  await page.getByText(/ПР-001 .сквозная нумерация/).waitFor();
  assert.equal(await page.evaluate(() => window.form.dirty()), true);
  const tag = page.getByRole('button', { name: 'Клён', exact: true });
  await tag.click();
  await tag.click();
  const actual = await read();
  assert.deepEqual(actual.find(f => f.companyId === '1'), { ...companies[0],
    template: { ...base, payment: 'Новая оплата', layout: 'photo' } });
  assert.deepEqual(actual.find(f => f.companyId === '2'), companies[1]);
});

test('Постоянный шаблон: до сохранения видны серия и правила выдачи номера', async t => {
  const { page } = await mount(t);
  await page.route('**/api/offers/projects/abc/preview-pdf', route => route.fulfill({ status: 503 }));
  await page.evaluate(async template => {
    const { session } = await import('./core/api.js');
    session.user = { id: 'manager', role: 'manager', sections: ['offers'], canMoney: true };
    session.access = 'local-fixture';
    const { savedTemplate } = await import('./sections/offers/project-design.js');
    const firm = { companyId: '1', template };
    document.querySelector('main').replaceChildren(savedTemplate({ id: 'abc', title: 'ТЗ', version: 1,
      companies: [firm] }, firm, 'Клён', {}));
  }, base);
  await page.getByText('Настроить оформление').click();
  const dialog = page.getByRole('dialog', { name: 'Оформление КП · Клён' });
  await dialog.getByText('Сохранить как шаблон фирмы').waitFor();
  await dialog.getByText(/Сервер присвоит номер при выпуске КП/).waitFor();
  await dialog.getByText(/26-0001/).waitFor();
  await dialog.locator('select').first().selectOption('compact');
  await dialog.getByText(/Исх. № 00001.2026/).waitFor();
  assert.ok(await dialog.getByText('Сохранить как шаблон фирмы').isDisabled());
  await dialog.getByText('Отмена').click();
});

test('Выбрать все три фирмы добавляет только доступные и сохраняет введённые наценки, шаблоны и прошлый выбор', async t => {
  const available = firms.map((f, index) => ({ ...f, hasBlank: index < 3 }));
  const companies = ['4', '2'].map(companyId => ({ companyId, markupPct: 7, template: { ...base } }));
  const { page, read } = await mount(t, companies, available);
  const all = page.getByRole('button', { name: 'Выбрать все три фирмы' });
  assert.deepEqual(await read(), companies);
  await page.getByLabel('Наценка для Сосна, %').fill('12,5');
  await all.click();
  await page.locator('summary').filter({ hasText: 'Фотолист' }).waitFor();
  await page.locator('summary').filter({ hasText: 'Берёза' }).filter({ hasText: 'Таблица' }).waitFor();
  assert.ok(await all.isDisabled());
  assert.deepEqual(await read(), [companies[0], { ...companies[1], markupPct: 12.5 },
    { companyId: '1', markupPct: 0, template: templates[0] }, { companyId: '3', markupPct: 0, template: templates[2] }]);
  await page.getByRole('button', { name: 'Сосна', exact: true }).click();
  await all.click();
  assert.equal((await read()).at(-1).markupPct, 12.5);
});

test('Ручное КП: в новом формате только бланки фирмы, в прежнем сохранён старый выбор', async t => {
  const { page } = await mount(t);
  const blanks = [{ id: 'a', name: 'Клён', page: 1, companyId: '1' },
    { id: 'b', name: 'Сосна', page: 1, companyId: '2' }, { id: 'c', name: 'Общий', page: 1 },
    { id: 'd', name: 'Оборот', page: 2, companyId: '1' }];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET' || path === '/api/offers/companies') return route.fallback();
    return route.fulfill({ json: { items: path === '/api/offers/backgrounds' ? blanks : [] } });
  });
  const display = row => page.evaluate(async row => {
    const { offers } = await import('./sections/offers.js');
    const { buildForm } = await import('./ui/kit/index.js');
    const fields = await offers.form.fields(row);
    window.manual = buildForm(fields.filter(f => ['companyId', 'bg1Id', 'bg2Id'].includes(f.key)), row || {});
    document.querySelector('main').replaceChildren(window.manual.el);
  }, row);
  const first = page.getByLabel('Бланк первой страницы', { exact: true });
  const second = page.getByLabel('Бланк второй и следующих страниц', { exact: true });
  const options = loc => loc.evaluate(sel => Array.from(sel.options, o => o.value));
  await display(null);
  assert.deepEqual(await options(first), ['']);
  await page.evaluate(() => window.manual.set('companyId', '1'));
  assert.deepEqual(await options(first), ['', 'a']);
  assert.deepEqual(await options(second), ['', 'none', 'd']);
  await first.selectOption('a');
  await second.selectOption('none');
  assert.deepEqual(await page.evaluate(() => window.manual.read().values), { companyId: '1', bg1Id: 'a', bg2Id: 'none' });
  await page.evaluate(() => window.manual.set('companyId', '2'));
  assert.deepEqual(await options(first), ['', 'b']);
  assert.equal(await first.inputValue(), '');
  assert.equal(await second.inputValue(), 'none');
  const old = { id: 'old', companyId: '1', bg1Id: 'b' };
  await display(old);
  assert.deepEqual(await options(first), ['', 'a', 'b', 'c']);
  assert.equal(await first.inputValue(), 'b');
  await display({ ...old, firmBlanksOnly: true });
  assert.deepEqual(await options(first), ['', 'a']);
  assert.equal(await first.inputValue(), '');
});

test('КП с номером открывает согласованный источник, отдельная копия остаётся редактируемой', async t => {
  const { page } = await mount(t);
  await page.evaluate(async () => {
    const { session } = await import('./core/api.js');
    session.user = { role: 'manager', canMoney: true };
    const { offerEditorButton } = await import('./sections/offers/editor.js');
    location.hash = 'offers?open=card';
    const row = { status: 'draft', id: 'card', issuedFrom: '123456789012345678901234' };
    document.querySelector('main').replaceChildren(offerEditorButton(row, {}));
    window.copy = () => document.querySelector('main').replaceChildren(offerEditorButton({ status: 'draft', id: 'copy' }, {}));
  });
  const button = name => page.getByRole('button', { name, exact: true });
  assert.equal(await button('Редактировать').count(), 0);
  await button('Открыть исходное КП').click();
  assert.match(page.url(), /of=offerproject/);
  assert.match(page.url(), /open=123456789012345678901234/);
  await page.evaluate(() => window.copy());
  await button('Редактировать').waitFor();
});

test('Редактор КП показывает лист и свойства выбранной позиции, защищает строки источника', async t => {
  const { page } = await mount(t);
  await page.locator('main').evaluate(el => { el.textContent = 'КП-1 · Стол · 1 шт. / Стул · 2 шт. · 0,00 ₽'; });
  const pdf = await page.pdf({ format: 'A4' });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fallback();
    if (path === '/api/offers/demo/pdf') return route.fulfill({ contentType: 'application/pdf', body: pdf });
    if (path === '/api/offers/demo') return route.fulfill({ json: {
      number: 'КП-1', companyName: 'Клён', status: 'draft', date: '2026-01-01',
      items: [{ productName: 'Стол', quantity: 1 }, { productName: 'Стул', sourceRowKey: 'row-1', quantity: 2, unitPrice: 0 }],
    } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.evaluate(async () => {
    const { session } = await import('./core/api.js');
    session.user = { role: 'manager', canMoney: true };
    const { openOfferEditor } = await import('./sections/offers/editor.js');
    await Promise.all([openOfferEditor('demo'), openOfferEditor('demo')]);
  });
  const root = page.locator('.offer-editor');
  assert.equal(await root.count(), 1);
  assert.equal(await root.locator('.bk-stat').innerText(), 'Сохранённая версия');
  await root.locator('canvas').waitFor();
  const action = name => root.getByRole('button', { name, exact: true });
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await root.locator('.offer-toolbar').getByText('Условия').click();
    await root.locator('.bk-side textarea').first().waitFor();
    await action('Поля КП').click();
    await root.locator('.bk-side input[type=date]').first().waitFor();
    await root.locator('nav button').filter({ hasText: 'Стол' }).click();
    assert.equal(await root.locator('nav button').filter({ hasText: 'Стол' }).locator('small').innerText(), 'Нет цены');
    assert.match(await root.locator('nav button').filter({ hasText: 'Стул' }).locator('small').innerText(), /^0,00/);
    await action('Редактировать позицию').click();
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    await action('Добавить позицию').click();
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
    assert.equal(await root.locator('.offer-toolbar .num').textContent(), 'Позиций: 2');
    await root.locator('nav button').filter({ hasText: 'Стул' }).click();
    assert.equal(await action('Редактировать позицию').count(), 0);
    assert.equal(await root.locator('.offer-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    assert.equal(await action('Сохранить').isDisabled(), true);
  }
  await action('Закрыть').click();
  await root.waitFor({ state: 'detached' });
});

test('Редактор КП при отказе второго листа не оставляет для правки первый', async t => {
  const { page } = await mount(t);
  const pdf = await page.pdf({ format: 'A4' });
  // Счётчик обещает два листа, а сам PDF содержит один. Запрос не опаздывает.
  const headers = {
    'x-offer-pages': JSON.stringify({ count: 2, rows: [], blocks: {} }),
    'x-offer-geometry': gzipSync(JSON.stringify({ pages: [[{ key: 'customer', x: 50, y: 120, w: 200, h: 30 }], []] })).toString('base64'),
  };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fallback();
    if (path === '/api/offers/demo/pdf') return route.fulfill({ contentType: 'application/pdf', body: pdf, headers });
    if (path === '/api/offers/demo') return route.fulfill({ json: {
      number: 'КП-1', companyName: 'Клён', status: 'draft', date: '2026-01-01', customer: 'Заказчик',
      items: [{ productName: 'Стол', quantity: 1 }],
    } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.evaluate(async () => {
    const { session } = await import('./core/api.js');
    session.user = { role: 'manager', canMoney: true };
    const { openOfferEditor } = await import('./sections/offers/editor.js');
    await openOfferEditor('demo');
  });
  const root = page.locator('.offer-editor');
  const customer = root.locator('.offer-hit[data-area="customer/"]');
  await customer.waitFor();
  await root.getByRole('button', { name: 'Далее', exact: true }).click();
  await root.locator('.bk-stat').filter({ hasText: 'Не удалось показать лист' }).waitFor();
  if (await customer.count()) await customer.press('Enter');
  assert.equal(await root.locator('[data-offer-input]').count(), 0);
  assert.equal(await root.locator('.offer-hit, canvas').count(), 0);
  await root.getByRole('button', { name: 'Назад', exact: true }).click();
  // Настоящее нажатие без повторного наведения на поле после перерисовки PDF.
  await customer.focus();
  const firstCanvas = await root.locator('canvas').elementHandle();
  await page.setViewportSize({ width: 1200, height: 980 });
  await page.waitForFunction(canvas => !canvas.isConnected, firstCanvas);
  assert.ok(await customer.evaluate(el => el === document.activeElement), 'На новом слое листа потерян фокус заказчика');
  await page.keyboard.press('Enter');
  assert.equal(await root.locator('.bk-stat').innerText(), 'Сохранённая версия');
  assert.equal(await root.locator('[data-offer-input]').inputValue(), 'Заказчик');
  await root.locator('[data-offer-input]').fill('Новый заказчик');
  assert.equal(await customer.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', cancelable: true }))), true);
  for (const selector of ['.bk-side', '.bk-toc']) {
    assert.equal(await root.locator(selector).evaluate(el => el.inert), true);
  }
  await root.locator('.bk-side').getByLabel('Объект', { exact: true }).evaluate(el => el.focus());
  assert.equal(await page.evaluate(() => document.activeElement.value), 'Новый заказчик');
  await page.keyboard.press('Escape');
  assert.equal(await root.locator('.bk-side').evaluate(el => el.inert), false);
  assert.equal(await root.getByRole('button', { name: 'Закрыть', exact: true }).isEnabled(), true);
  let failed = false;
  let restored = false;
  await page.route('**/api/offers/demo/preview', route => {
    failed = !restored && route.request().postDataJSON().objectName === 'Новая площадка';
    return failed ? route.fulfill({ status: 503, json: { message: 'Отказ PDF' } })
      : route.fulfill({ contentType: 'application/pdf', body: pdf, headers });
  });
  const object = root.locator('.bk-side').getByLabel('Объект', { exact: true });
  await object.fill('Новая площадка');
  await customer.waitFor({ state: 'detached' });
  assert.ok(failed);
  assert.equal(await root.locator('.offer-hit, canvas').count(), 0);
  assert.equal(await object.inputValue(), 'Новая площадка');
  for (const name of ['Сохранить', 'Печать', 'Скачать PDF', 'Добавить текст']) {
    assert.equal(await root.getByRole('button', { name, exact: true }).isDisabled(), true);
  }
  restored = true;
  await root.getByRole('button', { name: 'Повторить', exact: true }).click();
  await customer.waitFor();
  assert.equal(await object.inputValue(), 'Новая площадка');
  assert.equal(await root.getByRole('button', { name: 'Повторить', exact: true }).count(), 0);
  assert.equal(failed, false);
});
