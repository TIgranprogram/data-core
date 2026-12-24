import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

async function openRegistry(t, success = false) {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1536, height: 864 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const base = 'http://127.0.0.1:4362';
  const user = { id: 'test', role: 'manager', sections: ['offers'], canMoney: true };
  const id = '111111111111111111111111';
  const calls = [], errors = [];
  const templates = new Map(['По согласованию', 'При получении', 'Аванс'].map((term, i) =>
    ['/api/offers/projects/templates/' + String(i + 1).repeat(24), term]));
  const requests = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/offers/projects/templates/')) requests.push([request.method(), path]);
  });
  const checkTemplates = (retry = false) => {
    const keys = [...templates.keys()];
    if (retry) keys.push(keys[1]);
    assert.deepEqual(requests.map(([method, path]) => method + ' ' + path).sort(), keys.map(path => 'GET ' + path).sort());
  };
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(u => {
    localStorage.setItem('dca_user', JSON.stringify(u));
    for (const key of ['dca_access', 'dca_refresh']) localStorage.setItem(key, 'synthetic');
  }, user);
  await page.route('**/*', async r => {
    const { origin, pathname: p } = new URL(r.request().url());
    if (origin !== base) return r.abort();
    if (p.startsWith('/app/')) {
      const file = p.slice(5) || 'index.html';
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
      try { return await r.fulfill({ contentType: mime[extname(file)], body: await readFile(new URL('../' + file, import.meta.url)) }); }
      catch { return r.fulfill({ status: 404 }); }
    }
    if (p === '/uploads/test.png') return r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') });
    if (p === '/api/auth/me') return r.fulfill({ json: user });
    if (templates.has(p) && r.request().method() === 'GET') {
      return r.fulfill({ json: { template: { layout: 'photo', payment: templates.get(p) } } });
    }
    if (p === '/api/offers/companies') return r.fulfill({ json: { items: ['Север', 'Юг', 'Запад'].map((name, i) => ({
      id: String(i + 1).repeat(24), name, hasBlank: true,
    })) } });
    if (['/api/offers', '/api/offers/pack'].includes(p) && r.request().method() === 'POST') {
      calls.push(r.request().postDataJSON());
      if (success) {
        const items = calls.at(-1).companies.map((c, i) => ({ id: String(i + 4).repeat(24), companyId: c.companyId }));
        return r.fulfill({ json: { items, packId: 'test' } });
      }
      return r.fulfill({ status: 400, json: { message: 'Отказ записи' } });
    }
    return r.fulfill({ json: { items: [], total: 0, page: 1, limit: 50 } });
  });
  const click = name => page.getByRole('button', { name, exact: true }).last().click();
  await page.goto(base + '/app/#offers');
  return { page, click, errors, calls, id, user, checkTemplates };
}

test('КП · после создания пакета открывается первый документ', async t => {
  const { page, click, calls } = await openRegistry(t, true);
  await click('+ КП');
  await page.locator('[name=customer]').fill('Заказчик');
  await page.getByRole('checkbox', { name: 'Юг' }).check();
  await click('+ Позиция');
  await page.getByLabel('Название', { exact: true }).fill('Скамья');
  await click('Добавить в КП');
  await click('Создать');
  await page.waitForURL(/open=4444/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].companies.length, 2);
});

test('КП · основной экран, расчёт по фирмам и возврат из шаблонов', async t => {
  const { page, click, errors, calls, checkTemplates } = await openRegistry(t);
  await click('+ КП');
  await page.locator('[name=customer]').fill('Строительная компания');
  await page.locator('[name=title]').fill('Мебель для ресторана');
  await page.locator('[name=objectName]').fill('Летняя веранда');
  await click('Условия');
  await page.locator('[name=terms]').fill('Поставка на объект');
  await click('Условия');
  await click('+ Позиция');
  await page.getByLabel('Название', { exact: true }).fill('Барный стул с опорой');
  await page.getByLabel('Количество', { exact: true }).fill('2');
  await page.getByLabel('Цена за единицу, ₽', { exact: true }).fill('52965');
  await click('Добавить в КП');
  await page.getByText('Барный стул с опорой', { exact: true }).first().waitFor();
  await page.getByRole('checkbox', { name: 'Юг' }).check();
  await page.getByLabel('Наценка для Юг, %').fill('10');
  assert.match(await page.locator('[data-offer-new-firms]').innerText(), /116\s524,00/);
  await page.getByText('Шаблоны фирм', { exact: true }).click();
  await page.getByText('По согласованию', { exact: true }).waitFor();
  await page.getByText('При получении', { exact: true }).waitFor();
  await page.getByText('Аванс', { exact: true }).waitFor();
  checkTemplates();
  if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/templates.png', animations: 'disabled' });
  const cards = page.locator('[data-offer-new-templates] > *');
  for (const name of ['Север', 'Юг', 'Запад']) {
    const firm = cards.filter({ hasText: name });
    assert.equal(await firm.count(), 1);
    assert.match(await firm.innerText(), ({ Север: /По согласованию/, Юг: /При получении/, Запад: /Аванс/ })[name]);
  }
  assert.equal(await page.getByText('Фотолист', { exact: true }).count(), 3);
  assert.equal(calls.length, 0);
  await page.getByText('Состав КП', { exact: true }).first().click();
  assert.equal(await page.locator('[name=title]').inputValue(), 'Мебель для ресторана');
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      document.body.style.zoom = theme === 'light' ? '100%' : '125%';
    }, theme);
    if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/new-' + theme + '.png', animations: 'disabled' });
  }
  await click('Создать');
  await page.getByText('Отказ записи', { exact: false }).first().waitFor();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].companies.map(c => c.markupPercent), [0, 10]);
  assert.equal(calls[0].items[0].unitPrice, 52965);
  assert.equal(calls[0].terms, 'Поставка на объект');
  await page.getByRole('checkbox', { name: 'Север' }).uncheck();
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/offers') && r.request().method() === 'POST'),
    click('Создать'),
  ]);
  assert.equal(calls[1].items[0].unitPrice, 58262);
  assert.equal(calls[1].companyId, '2'.repeat(24));
  assert.equal(await page.locator('[name=title]').inputValue(), 'Мебель для ресторана');
  assert.deepEqual(errors, []);
});

test('КП · расширенная форма, состав, отказ записи, правка и возврат', async t => {
  const { page, click, errors, calls, id, user } = await openRegistry(t);
  const other = page.getByRole('button', { name: /Другие способы/ });
  await other.press('Enter');
  await page.getByRole('menuitem', { name: 'Новое КП по шагам' }).waitFor();
  await page.getByRole('menuitem', { name: 'КП из ТЗ' }).waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(u => localStorage.setItem('dca_user', JSON.stringify({ ...u, canMoney: false })), user);
  await other.press('Enter');
  assert.equal(await page.getByRole('menuitem').count(), 0);
  assert.equal(await page.getByRole('menuitem', { name: 'КП из ТЗ' }).count(), 0);
  await page.keyboard.press('Escape');
  await page.evaluate(u => localStorage.setItem('dca_user', JSON.stringify(u)), user);
  await other.click();
  await page.getByRole('menuitem', { name: 'Расширенная форма' }).click();
  const rows = page.locator('.of-line');
  await rows.waitFor();
  await page.locator('[name=companyId]').selectOption(id);
  await page.locator('[name=customer]').fill('Заказчик тест');
  await rows.getByLabel('Название *').fill('Скамья');
  for (const badPrice of ['-1', 'ошибка']) {
    await rows.getByLabel('Цена, ₽').fill(badPrice);
    await click('Создать');
    await rows.locator('input[aria-invalid=true]').waitFor();
    assert.equal(calls.length, 0);
    assert.equal(await rows.getByLabel('Цена, ₽').inputValue(), badPrice);
  }
  await rows.getByLabel('Цена, ₽').fill('23500');
  await rows.getByLabel('Кол-во').fill('2');
  await click('Создать');
  await page.getByText('Отказ записи', { exact: false }).first().waitFor();
  assert.equal(calls[0].items[0].quantity, 2);
  assert.equal(await rows.getByLabel('Название *').inputValue(), 'Скамья');
  await page.evaluate(async () => {
    const { offers } = await import('/app/sections/offers.js');
    const fields = await offers.form.fields({ id: 'abc' });
    window.widget = fields.find(f => f.key === 'items').widget([
      { productName: 'Качели', quantity: 2, unit: 'шт', unitPrice: 23500, photoUrl: '/uploads/test.png', description: 'Стальной каркас, подвес на цепях' },
      { productName: 'Скамья', quantity: 1, unit: 'шт', photoUrl: 'https://other.invalid/img.png' },
    ]);
    document.querySelector('.of-lines').replaceWith(window.widget.el);
  });
  await page.waitForFunction(() => document.querySelector('.of-line img')?.naturalWidth > 0);
  assert.equal(await rows.last().locator('img').count(), 0);
  assert.match(await page.locator('.of-total').innerText(), /47\s*000.*без цены: 1/);
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      document.body.style.zoom = '125%';
    }, theme);
    await rows.first().scrollIntoViewIfNeeded();
    assert.ok(await page.locator('.of-lines .table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Все действия должны помещаться в форме');
    assert.ok(await rows.first().getByLabel('Ед.').evaluate(el => el.getBoundingClientRect().right <= el.closest('td').getBoundingClientRect().right));
    assert.equal(await rows.first().locator('td').count(), await page.locator('.of-lines thead th').count());
    if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/' + theme + '.png', animations: 'disabled' });
  }
  await rows.first().getByRole('button', { name: 'Редактировать позицию' }).press('Enter');
  await page.getByLabel('Название', { exact: true }).fill('Замена');
  await click('Отмена');
  assert.equal(await rows.first().getByLabel('Название *').inputValue(), 'Качели');
  await rows.last().getByRole('button', { name: 'Убрать строку' }).click();
  assert.equal(await rows.count(), 1);
  assert.equal(await page.evaluate(() => JSON.parse(window.widget.value)[0].photoUrl), '/uploads/test.png');
  await page.evaluate(async () => {
    const { offers } = await import('/app/sections/offers.js');
    const fields = await offers.form.fields({ id: 'abc' });
    window.widget = fields.find(f => f.key === 'items').widget([
      { productName: 'Исходная', quantity: 2, unit: 'шт', sourceRowKey: 'key', sourceLine: { lineAmount: 123 } },
      { productName: 'Бесплатная', quantity: 1, unitPrice: 0 },
    ]);
    document.querySelector('.of-lines').replaceWith(window.widget.el);
  });
  assert.equal(await rows.first().locator('input[readonly]').count(), 4);
  assert.equal(await rows.first().getByRole('button', { name: 'Убрать строку' }).count(), 0);
  assert.match(await page.locator('.of-total').innerText(), /^Итого: 123,00\s*₽$/);
  assert.equal(await page.evaluate(() => JSON.parse(window.widget.value)[1].unitPrice), 0);
  const totals = await page.evaluate(async () => {
    const { totalLabel } = await import('/app/sections/offers/items-widget.js');
    return totalLabel([{ quantity: 1, unitPrice: 40 }, { scopeState: 'excluded', sourceLine: { lineAmount: 60 } }]);
  });
  assert.match(totals, /Итого: 100,00\s*₽ · без исключённых: 40,00\s*₽/);
  assert.deepEqual(errors, []);
});

test('КП · сбой одной фирмы, повтор, пустые условия и длинный текст', async t => {
  const { page, click, calls, checkTemplates } = await openRegistry(t);
  let attempts = 0;
  await page.route('**/api/offers/projects/templates/*', route => {
    const url = route.request().url();
    if (url.endsWith('2'.repeat(24)) && !attempts++) return route.fulfill({ status: 400, json: { message: 'Не удалось получить шаблон' } });
    return route.fulfill({ json: { template: { layout: 'classic', payment: url.endsWith('1'.repeat(24)) ? 'А'.repeat(400) : '' } } });
  });
  await click('+ КП');
  await page.getByText('Шаблоны фирм', { exact: true }).click();
  const cards = page.locator('[data-offer-new-templates] > *');
  const south = cards.filter({ hasText: 'Юг' });
  await cards.filter({ hasText: 'Запад' }).getByText('Условия не указаны').waitFor();
  await south.getByRole('button', { name: 'Повторить' }).click();
  await south.getByText('Условия не указаны').waitFor();
  for (const theme of ['light', 'soft', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await cards.filter({ hasText: 'Север' }).getByText('А'.repeat(400)).waitFor();
    assert.ok(await cards.evaluateAll(nodes => nodes.every(n => n.scrollWidth <= n.clientWidth + 1)));
    if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/templates-' + theme + '.png', animations: 'disabled' });
  }
  checkTemplates(true);
  assert.equal(attempts, 2);
  assert.equal(calls.length, 0);
});
