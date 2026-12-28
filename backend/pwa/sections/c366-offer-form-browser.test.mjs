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

async function openTemplates(t, canSave = false, denied = false) {
  const registry = await openRegistry(t);
  const { page, click } = registry;
  const firms = ['СИЮ', 'ССЮ', 'ООО «Приват-деал»'].map((name, i) => ({
    id: String(i + 1).repeat(24), name, hasBlank: canSave || i < 2,
  }));
  const records = firms.map((_, i) => ({ version: i, canSave: canSave && i === 1,
    template: {
      layout: ['classic', 'compact', 'photo'][i], accent: '#134c81', photoSide: 'left', fontSize: 10,
      payment: ['Предоплата 50 %', 'После поставки', 'По договору'][i],
      delivery: 'В течение 15 рабочих дней', warranty: '12 месяцев', details: 'Учебная фирма',
    },
  }));
  const writes = [], images = [], backgroundRequests = [];
  let conflict = false;
  await page.route('**/api/offers/companies', r => r.fulfill({ json: { items: firms } }));
  await page.route('**/api/offers/projects/templates/*', route => {
    const req = route.request();
    const i = firms.findIndex(f => req.url().endsWith(f.id));
    if (denied && i === 0) return route.fulfill({ status: 404, json: { message: 'Шаблон недоступен' } });
    if (req.method() !== 'GET') {
      writes.push([req.method(), i, req.postDataJSON()]);
      if (conflict) return route.fulfill({ status: 409, json: { message: 'Шаблон фирмы изменился' } });
      records[i] = { ...records[i], version: records[i].version + 1, template: req.postDataJSON().template };
    }
    return route.fulfill({ json: records[i] });
  });
  const own = firms.filter(f => f.hasBlank).map((f, i) => ({ page: 1, companyId: f.id, isDefault: true, url: '/uploads/firm-' + i + '.png' }));
  const backgrounds = [
    { page: 1, companyId: null, isDefault: true, url: '/uploads/common.png' },
    { page: 2, companyId: firms[2].id, url: '/uploads/next.png' },
    { page: 1, companyId: firms[1].id, url: '/uploads/other.png' },
    ...own,
  ];
  await page.route('**/api/offers/backgrounds', route => {
    backgroundRequests.push(route.request().method());
    return route.fulfill({ json: { items: backgrounds } });
  });
  const blanks = await page.evaluate(names => names.map((name, i) => {
    const sheet = document.createElement('canvas'), ctx = sheet.getContext('2d');
    sheet.width = 595; sheet.height = 842;
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 595, 842);
    ctx.fillStyle = i ? '#134c81' : '#287045';
    ctx.fillRect(28, 93, 539, 3); ctx.fillRect(28, 787, 539, 3);
    ctx.font = 'bold 42px Arial'; ctx.fillText(name, 28, 70);
    ctx.font = '16px Arial'; ctx.fillText('Учебный бланк', 28, 815);
    return sheet.toDataURL().split(',')[1];
  }), firms.map(f => f.name));
  await page.route('**/uploads/**', route => {
    const path = new URL(route.request().url()).pathname;
    images.push(path);
    const idx = own.findIndex(b => b.url === path);
    if (idx < 0) return route.abort();
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(blanks[idx], 'base64') });
  });
  await click('+ КП');
  await page.locator('[name=customer]').fill('Дирекция парка');
  await page.getByRole('checkbox', { name: 'ССЮ' }).check();
  await page.getByLabel('Наценка для ССЮ, %').fill('12');
  await click('Условия');
  await page.locator('[name=terms]').fill('Срок по договору');
  await click('+ Позиция');
  await page.getByLabel('Название', { exact: true }).fill('Скамья');
  await page.getByLabel('Цена за единицу, ₽', { exact: true }).fill('12000');
  await click('Добавить в КП');
  await page.getByText('Шаблоны фирм', { exact: true }).click();
  const cards = page.locator('[data-offer-new-templates] > *');
  await cards.getByText('После поставки', { exact: true }).waitFor();
  const shot = async name => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/' + name + '-' + theme + '.png', animations: 'disabled' });
    }
  };
  return { ...registry, cards, firms, records, images, backgroundRequests, writes, shot, setConflict: value => { conflict = value; } };
}

test('C373 · недоступная фирма не запрашивает бланк даже при наличии бланков в кэше', async t => {
  const { page, cards, images, backgroundRequests, errors, calls, writes, records } = await openTemplates(t, false, true);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'soft'; });
  const title = cards.last().getByText('ООО «Приват-деал»', { exact: true });
  assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  const first = cards.first();
  await first.getByRole('button', { name: 'Повторить' }).waitFor();
  await first.getByText('СИЮ', { exact: true }).click();
  const view = page.locator('[data-offer-template-view]');
  await view.getByRole('button', { name: 'Повторить' }).waitFor();
  if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/denied-soft.png', animations: 'disabled' });
  assert.deepEqual([backgroundRequests, images], [[], []]);
  await cards.nth(1).getByText('ССЮ', { exact: true }).click();
  await page.getByAltText('Бланк первой страницы · ССЮ').waitFor();
  await first.getByText('СИЮ', { exact: true }).click();
  await view.getByRole('button', { name: 'Повторить' }).waitFor();
  assert.equal(await view.locator('img').count(), 0);
  assert.deepEqual(backgroundRequests, ['GET']);
  assert.deepEqual(images, ['/uploads/firm-1.png']);
  await page.route('**/api/offers/projects/templates/' + '1'.repeat(24), route => route.fulfill({ json: records[0] }));
  await view.getByRole('button', { name: 'Повторить' }).click();
  await page.getByAltText('Бланк первой страницы · СИЮ').waitFor();
  assert.ok(await first.getByRole('button').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  assert.equal(await page.getByText('Выйти без сохранения?').count(), 0);
  if (process.env.C366_SHOTS) await page.screenshot({ path: process.env.C366_SHOTS + '/firms-soft.png', animations: 'disabled' });
  assert.deepEqual([errors, calls, writes], [[], [], []]);
});

test('C373 · выбор бланка, запоздалый ответ, повтор и просмотр без права правки', async t => {
  const { page, click, errors, calls, cards, images, writes, shot } = await openTemplates(t);
  const positions = () => cards.evaluateAll(nodes => nodes.map(n => [n.offsetLeft, n.offsetTop, n.offsetHeight]));
  const before = await positions();
  assert.equal(new Set(before.map(row => row[1])).size, 1);
  await shot('cards');
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  await page.route('**/uploads/firm-0.png', async route => { await delay; return route.fallback(); });
  const pending = page.waitForRequest('**/uploads/firm-0.png');
  await cards.getByText('СИЮ', { exact: true }).click();
  await pending;
  await page.getByText('Загружаем бланк…').waitFor();
  const second = cards.nth(1).getByRole('button', { name: 'Открыть шаблон' });
  await page.route('**/uploads/firm-1.png', route => route.abort(), { times: 1 });
  await second.press('Enter');
  await click('Повторить загрузку бланка');
  const img = page.getByAltText('Бланк первой страницы · ССЮ');
  await img.waitFor();
  assert.ok(await cards.nth(1).getByRole('button').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await page.locator('[data-offer-template-view]').waitFor({ state: 'detached' });
  assert.equal(await page.getByText('Выйти без сохранения?').count(), 0);
  await second.click();
  await img.waitFor();
  const finished = page.waitForResponse('**/uploads/firm-0.png');
  release();
  await finished;
  await img.evaluate(el => el.decode());
  assert.equal(await page.getByRole('button', { name: 'Изменить шаблон' }).count(), 0);
  await shot('preview');
  assert.equal(await img.getAttribute('src'), '/uploads/firm-1.png');
  assert.deepEqual(await positions(), before);
  await cards.last().getByRole('button').press('Space');
  await page.getByText('У фирмы нет бланка первой страницы.').waitFor();
  assert.equal(await img.count(), 0);
  await shot('missing');
  assert.deepEqual(images.sort(), ['/uploads/firm-0.png', '/uploads/firm-1.png']);
  await click('К списку шаблонов');
  assert.equal(await cards.last().getByRole('button').evaluate(el => el === document.activeElement), true);
  await second.click();
  await img.waitFor();
  await click('К составу КП');
  assert.equal(await page.locator('[name=terms]').inputValue(), 'Срок по договору');
  assert.equal(await page.getByLabel('Наценка для ССЮ, %').inputValue(), '12');
  await page.getByText('Скамья', { exact: true }).first().waitFor();
  assert.deepEqual([errors, calls, writes], [[], [], []]);
});

test('C373 · отмена, версия шаблона, подтверждение PUT и конфликт без потери ввода', async t => {
  const { page, click, cards, firms, records, calls, writes, errors, shot, setConflict } = await openTemplates(t, true);
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot('firms');
  for (const [i, firm] of firms.entries()) {
    await cards.nth(i).getByRole('button').click();
    const image = page.getByAltText('Бланк первой страницы · ' + firm.name);
    await image.waitFor();
    assert.equal(await image.getAttribute('src'), '/uploads/firm-' + i + '.png');
    assert.equal(await page.getByRole('button', { name: 'Изменить шаблон' }).count(), Number(i === 1));
    await image.click();
    await page.getByRole('dialog', { name: 'Фото', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await image.waitFor();
  }
  await cards.nth(1).getByText('После поставки', { exact: true }).click();
  await click('Изменить шаблон');
  const payment = page.locator('[name=payment]');
  await payment.fill('Правка для отмены');
  await click('Отмена');
  await click('Да, отменить');
  assert.equal(writes.length, 0);
  await click('Изменить шаблон');
  assert.equal(await payment.inputValue(), 'После поставки');
  const changed = { ...records[1].template, payment: 'Аванс 30 %' };
  await payment.fill(changed.payment);
  await shot('edit');
  await click('Сохранить шаблон');
  await click('Отмена');
  assert.equal(writes.length, 0);
  await click('Сохранить шаблон');
  await click('Сохранить');
  await cards.nth(1).getByText(changed.payment, { exact: true }).waitFor();
  assert.deepEqual(writes, [['PUT', 1, { version: 1, template: changed }]]);
  const saved = page.getByText('Шаблон фирмы сохранён', { exact: true });
  await saved.waitFor();
  assert.ok(await saved.evaluate(el => !!el.closest('[role=status]')));
  await shot('saved');
  setConflict(true);
  await click('Изменить шаблон');
  assert.equal(await saved.count(), 0);
  await payment.fill('Не потерять');
  await click('Сохранить шаблон');
  await click('Сохранить');
  await page.getByText(/Шаблон фирмы изменился/).waitFor();
  assert.equal(await saved.count(), 0);
  assert.equal(await payment.inputValue(), 'Не потерять');
  assert.equal(writes[1][2].version, 2);
  assert.ok(await page.getByRole('button', { name: 'Сохранить шаблон' }).isDisabled());
  await shot('conflict');
  await click('Загрузить свежий шаблон');
  await click('Загрузить');
  await click('К списку шаблонов');
  await click('К составу КП');
  assert.deepEqual([errors, calls], [[], []]);
  await click('Создать');
  await page.getByText('Отказ записи', { exact: false }).first().waitFor();
  assert.equal(calls[0].terms, 'Срок по договору');
  assert.deepEqual(calls[0].companies.map(c => c.markupPercent), [0, 12]);
  assert.equal(calls[0].items[0].unitPrice, 12000);
});
