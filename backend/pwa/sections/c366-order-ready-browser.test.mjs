import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'https://ready105.invalid';
const root = new URL('../', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), args: ['--disable-background-networking'] }); });
after(async () => browser?.close());

async function scenario(t, theme, stage, role = 'manager', empty = false) {
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: 'Europe/London', viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app/') return route.fulfill({ contentType: 'text/html', body:
      '<html lang="ru" data-theme="' + theme + '" style="zoom:125%"><link rel="stylesheet" href="ui/tokens.css">' +
      '<link rel="stylesheet" href="ui/base.css"><link rel="stylesheet" href="ui/list.css"><link rel="stylesheet" href="ui/form.css">' +
      '<link rel="stylesheet" href="ui/screens.css"><link rel="stylesheet" href="ui/kit/kit.css"><body><main></main></body></html>' });
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5), root);
      if (url.pathname === '/app/sections/salesorders.js') return route.fulfill({ contentType: 'text/javascript', body: await readFile(file, 'utf8') + '\nexport { runPane };' });
      const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
      if (file.href.startsWith(root.href) && mime[extname(file.pathname)]) return route.fulfill({ contentType: mime[extname(file.pathname)], body: await readFile(file) });
    }
    if (url.pathname === '/api/production-orders/T105/readiness') return route.fulfill({ json: {
      ready: false, checks: [
        { key: 'lines', label: 'В заказе есть позиции', ok: !empty, hint: empty ? 'Добавьте позиции в договор' : '' },
        { key: 'made', label: 'Изделия изготовлены', ok: false, hint: 'Ещё в работе: 2 заданий', href: '#work?q=T105' },
        { key: 'issued', label: 'Материалы со склада: не бронировались и не выдавались', ok: true, state: 'unknown', hint: 'Проверьте, нужны ли материалы со склада под этот заказ' },
      ],
    } });
    if (req.method() === 'GET' && /\/(shipments|history)$/.test(url.pathname)) return route.fulfill({ json: { items: [] } });
    errors.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin + '/app/');
  await page.evaluate(async ({ stage, role, empty }) => {
    localStorage.setItem('dca_user', JSON.stringify({ role, sections: ['salesorders'] }));
    const { runPane } = await import('./sections/salesorders.js');
    const order = { id: 'contract', stage, lines: empty ? [] : [{ id: 'A', qty: 6, shipped: stage === 'partly' ? 4 : 0 }] };
    document.querySelector('main').append(runPane({ key: 'T105', stage, orders: [order] }, {}));
  }, { stage, role, empty });
  await page.waitForLoadState('networkidle');
  return page;
}

for (const stage of ['production', 'partly']) test('Проверки изготовления и склада · ' + stage, async t => {
  const page = await scenario(t, stage === 'partly' ? 'dark' : 'light', stage);
  const table = page.getByRole('table', { name: 'Проверка заказа' });
  assert.deepEqual(await table.locator('th').allTextContents(), ['Проверка заказа', 'Требуется', 'Фактически', 'Отклонение']);
  assert.ok(await table.locator('td').evaluateAll(cells => cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1)));
  const made = table.locator('tbody tr').filter({ hasText: 'Изготовление' });
  assert.deepEqual(await made.locator('td').allTextContents(), ['Изготовление', 'Изделия изготовлены', 'Ещё в работе: 2 заданий', 'Не завершено Открыть']);
  assert.equal(await made.locator('a').getAttribute('href'), '#work?q=T105');
  assert.match(await table.innerText(), /Нет данных/);
  assert.equal(await page.getByText('Отметить: готов к отгрузке').count(), stage === 'partly' ? 0 : 1);
});

test('Подтверждение называет оставшиеся задания, отказ ничего не отправляет', async t => {
  const page = await scenario(t, 'soft', 'production');
  await page.getByText('Отметить: готов к отгрузке').click();
  const confirm = page.getByText('Да, отметить', { exact: true });
  await confirm.waitFor();
  assert.match(await page.locator('body').innerText(), /Не выполнено: Изделия изготовлены[^.]*Ещё в работе: 2 заданий/);
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden' });
});

for (const role of ['manager', 'director']) test('Пустой договор · ' + role, async t => {
  const page = await scenario(t, 'light', 'new', role, true);
  assert.equal(await page.getByText('Добавить позицию').count(), role === 'manager' ? 1 : 0);
  assert.equal(await page.getByText('Отметить: готов к отгрузке').count(), 0);
  assert.match(await page.locator('main').innerText(), /Добавьте позиции в договор/);
});
