import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://orders108.invalid';
const root = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html' };
const summary = { key: '108-26', productionNo: '108-26', stage: 'production', stageLabel: 'Производство', deadline: '2027-03-19T00:00:00Z' };
const row = { ...summary, orderIds: ['base'], orderNos: ['Д-108'], customers: ['Север'], companyNames: ['Завод'], lineCount: 2,
  readiness: { ready: false }, counts: { inWork: 1, design: 1, requests: 0 }, unassignedCount: 0, waitingDesignCount: 0 };
const subject = 'Поставка и монтаж оборудования для детской площадки рядом с прогулочной зоной и сквером в северной части квартала';
const lines = [
  { id: 'a', title: 'Качели', qty: 3, shipped: 1, unit: 'шт', workState: 'work', matched: true, photo: { url: '/photo.svg' } },
  { id: 'b', title: 'Карусель', qty: 2, shipped: 0, unit: 'шт', designState: 'work', matched: true },
];
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function fixture(t, theme, contract = 'base') {
  const page = await browser.newPage({ viewport: { width: 1152, height: 800 }, deviceScaleFactor: 1.25, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  const errors = [], reads = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const user = { id: 'viewer', role: 'user', canMoney: false, sections: ['salesorders', 'work', 'design'] };
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dc-theme', theme);
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, { user, theme });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (!['GET', 'HEAD'].includes(req.method())) { errors.push(req.method() + ' ' + path); return route.abort(); }
    if (path.startsWith('/app/')) {
      const file = new URL(path.slice(5) || 'index.html', root);
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) {
        return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
      }
      return route.fulfill({ status: 404 });
    }
    if (path === '/photo.svg') return route.fulfill({ contentType: mime['.svg'], body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="70"><path d="M12 60L30 8H60L78 60M35 8V40H55V8" stroke="#14685c" stroke-width="5" fill="none"/></svg>' });
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/production-orders') return route.fulfill({ json: { items: [row], total: 1, counts: { active: 1, all: 1 } } });
    if (path === '/api/production-orders/108-26') {
      reads.push(path);
      // GET карточки, в отличие от списка, не возвращает counts и readiness.
      return route.fulfill({ json: { ...summary, orders: [{ ...summary, id: contract, orderNo: 'Д-108', customer: 'Север', companyName: 'Завод', responsible: 'А. Соловьёв', title: subject, lines }] } });
    }
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto(origin + '/app/#salesorders?view=table&filter=active');
  const group = page.locator('.registry-group').getByRole('button', { name: /Север/ });
  const toggle = page.getByRole('button', { name: 'Сведения · 108-26' });
  await group.waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  await group.press('Enter');
  assert.equal(await toggle.isVisible(), false);
  await group.press('Space');
  await page.getByText('108-26', { exact: true }).click();
  const preview = page.locator('tr.registry-preview');
  const body = preview.locator('.registry-body');
  const table = preview.getByRole('table', { name: 'Состав заказа' });
  await table.waitFor();
  await preview.evaluate(p => p.scrollIntoView({ block: 'center' }));
  const tab = name => preview.getByRole('button', { name, exact: true });
  const shot = async name => {
    if (process.env.C366_ORDER_EVIDENCE) await page.screenshot({ path: join(process.env.C366_ORDER_EVIDENCE, theme + '-' + name + '.png'), animations: 'disabled' });
  };
  return { page, toggle, preview, body, table, tab, shot, reads };
}

for (const theme of ['light', 'dark', 'soft']) {
  test('108 · разные стадии и фото, боковая карточка только по явной кнопке · ' + theme, async t => {
    const { page, toggle, table, tab, shot, reads } = await fixture(t, theme);
    const rows = table.locator('tbody tr');
    await page.waitForFunction(() => document.querySelector('.registry-preview td img')?.naturalWidth === 90);
    await shot('positions');
    assert.equal(await rows.count(), 2);
    assert.deepEqual(await rows.first().locator('td').allTextContents().then(c => c.slice(1)),
      ['Качели', '3 шт', '2 шт', 'Отгружено 1 из 3 · В изготовлении']);
    assert.deepEqual(await rows.last().locator('td').allTextContents().then(c => c.slice(1)),
      ['Карусель', '2 шт', '2 шт', 'Проектирование']);
    assert.equal(await rows.last().locator('.mt-nopic').count(), 1);
    await rows.first().getByRole('button', { name: 'Открыть фото крупно' }).press('Enter');
    await page.getByRole('button', { name: 'Закрыть фото' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Закрыть фото' }).waitFor({ state: 'hidden' });
    await rows.last().getByText('Карусель', { exact: true }).click();
    assert.equal(await page.locator('aside.drawer:visible').count(), 0);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(reads.length, 1);
    await tab('Открыть заказ').press('Enter');
    await page.getByRole('dialog').getByRole('table', { name: 'Позиции заказа' }).waitFor();
  });

  test('108 · основное, следующий шаг и устойчивость нижних вкладок · ' + theme, async t => {
    const { page, toggle, preview, body, tab, table, shot, reads } = await fixture(t, theme);
    const bounds = () => preview.locator('.registry-actions button').evaluateAll(buttons => buttons.map(b => {
      const box = b.getBoundingClientRect(), panel = b.closest('.registry-preview').getBoundingClientRect();
      return [box.x - panel.x, box.y - panel.y, box.width, box.height];
    }));
    const before = await bounds();
    await tab('Основное').press('Space');
    await shot('main');
    const info = await body.innerText();
    for (const value of ['108-26', 'Север', 'Д-108', 'Производство', '19.03.2027', 'А. Соловьёв', subject]) assert.ok(info.includes(value), info);
    assert.ok(await body.evaluate(b => b.scrollWidth <= b.clientWidth + 1));
    await body.evaluate(b => b.scrollTop = b.scrollHeight);
    await shot('main-end');
    const visible = await body.getByText('А. Соловьёв', { exact: true }).evaluate(node => {
      const field = node.getBoundingClientRect(), box = node.closest('.registry-body').getBoundingClientRect();
      return field.top >= box.top && field.bottom <= box.bottom;
    });
    assert.ok(visible);
    assert.doesNotMatch(info, /Сумма|₽/);
    assert.deepEqual(await bounds(), before);
    assert.equal(await tab('Следующий шаг').count(), 1);
    await tab('Следующий шаг').press('Enter');
    assert.equal(await body.evaluate(b => b.scrollTop), 0);
    await shot('next');
    assert.match(await body.innerText(), /Изготовление: 1 задание в работе/);
    assert.equal(await tab('Следующий шаг').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await bounds(), before);
    await tab('Позиции').click();
    assert.equal(await table.isVisible(), true);
    assert.deepEqual(await bounds(), before);
    assert.equal(reads.length, 1);
    assert.equal(await page.locator('aside.drawer:visible').count(), 0);
    await tab('Позиции').press('Escape');
    assert.ok(await toggle.evaluate(b => b === document.activeElement));
    assert.equal(await preview.count(), 0);
  });
}

test('108 · после замены договора не показывать счётчик заданий старого состава', async t => {
  const { body, tab } = await fixture(t, 'light', 'replacement');
  assert.equal(await tab('Следующий шаг').count(), 1);
  await tab('Следующий шаг').click();
  assert.match(await body.innerText(), /Обновите список заказов/);
  assert.doesNotMatch(await body.innerText(), /Изготовление.*1/);
});
