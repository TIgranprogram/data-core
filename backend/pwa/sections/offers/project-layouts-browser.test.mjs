import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const base = { layout: 'classic', accent: '#545454', photoSide: 'right', payment: 'Аванс 20%', delivery: 'Со склада',
  warranty: '12 месяцев', details: 'ИНН 123', fontSize: 11 };
const firms = ['Клён', 'Сосна', 'Берёза', 'Ольха'].map((name, i) => ({ id: String(i + 1), name, hasBlank: true }));

async function mount(t, companies = []) {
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
    if (path === '/api/offers/companies') return route.fulfill({ json: { items: firms } });
    if (path.startsWith('/api/offers/projects/templates/')) {
      const version = path.endsWith('/4') ? 3 : 0;
      return route.fulfill({ json: { version, template: base } });
    }
    if (path === '/app/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="ru"><meta charset="utf-8">' +
      ['tokens','base','form','panels','kit/kit'].map(file => '<link rel="stylesheet" href="ui/' + file + '.css">').join('') + '<main></main>' });
    if (!/^\/app\/[a-zA-Z0-9_./-]+\.(js|css)$/.test(path)) return route.abort();
    return route.fulfill({ contentType: path.endsWith('.js') ? 'application/javascript' : 'text/css',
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

test('Проект КП: три стиля по порядку, четвёртая фирма со своим оформлением', async t => {
  const { page, read, arrange } = await mount(t);
  const tag = name => page.getByRole('button', { name, exact: true });
  for (const firm of firms) await tag(firm.name).click();
  for (const [index, title] of ['Деловая спецификация', 'Смета', 'Каталог', 'Деловая спецификация'].entries()) {
    await page.locator('summary').filter({ hasText: firms[index].name }).filter({ hasText: title }).waitFor();
  }
  const values = await read();
  assert.deepEqual(values.map(({ template: f }) => [f.layout, f.accent, f.photoSide]), [
    ['classic', '#245182', 'left'], ['compact', '#147362', 'right'], ['photo', '#a74524', 'left'], ['classic', '#545454', 'right'],
  ]);
  assert.equal(await arrange.count(), 0);
  assert.deepEqual(values[3].template, base);
  await page.locator('summary').filter({ hasText: 'Берёза' }).click();
  const panel = page.locator('details').filter({ has: page.locator(':scope > summary').filter({ hasText: 'Берёза' }) }).last();
  await panel.locator('select').first().selectOption('classic');
  await arrange.waitFor();
  await tag('Берёза').click();
  await tag('Берёза').click();
  assert.equal((await read()).at(-1).template.layout, 'classic');
});

test('Проект КП: сохранённые дубли меняются только по кнопке, условия и наценки на месте', async t => {
  const companies = firms.slice(0, 3).map((f, index) => ({ companyId: f.id, markupPct: index + 10,
    template: { ...base, payment: 'Оплата ' + f.name } }));
  const { page, read, arrange } = await mount(t, companies);
  assert.equal(await page.evaluate(() => window.form.dirty()), false);
  assert.deepEqual(await read(), companies);
  await arrange.focus();
  await page.keyboard.press('Enter');
  const firstChanged = page.locator('summary').filter({ hasText: 'Сосна' });
  assert.ok(await firstChanged.evaluate(node => document.activeElement === node));
  assert.match(await page.getByRole('status').filter({ hasText: 'Макеты PDF' }).innerText(), /Обновлено шаблонов — 2/);
  const actual = await read();
  assert.deepEqual(actual, companies.map((f, i) => ({ ...f, template: { ...f.template, layout: ['classic','compact','photo'][i] } })));
  assert.equal(await page.evaluate(() => window.form.dirty()), true);
  assert.equal(await arrange.count(), 0);
});

test('Проект КП: после ввода оплаты первый клик сразу расставляет макеты', async t => {
  const companies = firms.slice(0, 2).map(f => ({ companyId: f.id, markupPct: 0, template: { ...base } }));
  const { page, read, arrange } = await mount(t, companies);
  await page.locator('summary').filter({ hasText: 'Клён' }).click();
  await page.locator('textarea').first().fill('Новая оплата');
  await arrange.click();
  const actual = await read();
  assert.deepEqual(actual.map(f => f.template.layout), ['classic', 'compact']);
  assert.equal(actual[0].template.payment, 'Новая оплата');
  assert.equal(actual[1].template.payment, base.payment);
  assert.equal(await arrange.count(), 0);
});
