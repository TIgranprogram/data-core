import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { test } from 'node:test';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const base = 'http://127.0.0.1:4357';
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const rows = Array.from({ length: 60 }, (_, i) => ({
  id: String(i + 1).padStart(24, '0'), number: (i ? 'КП-' : 'Другое-') + (100 + i),
  date: '2026-12-18', companyName: 'Фирма', customer: 'Заказчик ' + i,
  total: 480000 + i, status: 'draft', items: [],
}));

async function fixture(t, secondPage) {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(4500);
  const user = { id: 'c357', role: 'manager', sections: ['offers'], canMoney: true };
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== base) return route.abort();
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try { return await route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: await readFile(new URL('../' + file, import.meta.url)) }); }
      catch { return route.fulfill({ status: 404 }); }
    }
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path.startsWith('/api/offers') && req.method() !== 'GET') errors.push(req.method() + path);
    if (path === '/api/offers') {
      const p = url.searchParams, pageNo = Number(p.get('page')) || 1, limit = Number(p.get('limit')) || 25;
      const filtered = rows.filter(r => r.number.includes(p.get('q') || p.get('search') || ''));
      return route.fulfill({ json: { page: pageNo, limit, items: filtered.slice((pageNo - 1) * limit, pageNo * limit), total: filtered.length } });
    }
    const row = rows.find(r => path === '/api/offers/' + r.id);
    return route.fulfill({ json: row || { items: [], total: 0, page: 1, limit: 25 } });
  });
  if (secondPage) await page.route(url => url.pathname === '/api/offers' && url.searchParams.get('page') === '2', secondPage);
  await page.goto(base + '/app/#offers');
  const number = i => page.getByText(rows[i].number, { exact: true }).first();
  await number(0).waitFor();
  const search = page.getByPlaceholder('КП, заказчик, объект, позиция…');
  return { page, number, search, errors };
}

test('C357 · возврат к строке КП после поиска', async t => {
  const { page, number, search, errors } = await fixture(t);
  await page.locator('th.sortable').filter({ hasText: '№ КП' }).click();
  await page.waitForURL(/sort=number/);
  await search.fill('КП-');
  await number(0).waitFor({ state: 'hidden' });
  assert.equal(await number(46).count(), 0);
  await page.getByRole('button', { name: /Показать ещё/ }).click();
  const label = 'Сведения · ' + rows[46].number;
  // Снимаем координату именно на нажатой строке, до её замены при открытии.
  await page.evaluate(label => {
    document.addEventListener('pointerdown', event => {
      const row = event.target.closest('tr');
      if (row?.querySelector('.registry-toggle')?.getAttribute('aria-label') !== label) return;
      const { y, height } = row.getBoundingClientRect();
      window.clickedRow = { y, height };
    }, true);
  }, label);
  const listHash = await page.evaluate(() => location.hash);
  assert.equal(new URLSearchParams(listHash.split('?')[1]).get('q'), 'КП-');
  const close = page.locator('.k-close');
  for (const action of ['Закрыть', 'Escape', 'Назад']) {
    await page.evaluate(() => { window.clickedRow = null; });
    await number(46).click();
    const before = await page.evaluate(() => window.clickedRow);
    assert.ok(before?.height > 0, 'Клик по нужной строке КП');
    await page.getByRole('button', { name: 'Открыть карточку', exact: true }).click();
    await page.getByText('Сведения КП', { exact: true }).waitFor();
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('open'), rows[46].id);
    if (action === 'Закрыть') await close.click();
    else if (action === 'Escape') await page.keyboard.press('Escape');
    else await page.goBack();
    await close.waitFor({ state: 'detached' });
    await page.waitForURL(url => url.hash === listHash);
    assert.equal(await search.inputValue(), 'КП-');
    assert.equal(await number(0).count(), 0);
    await page.waitForFunction(label => document.activeElement?.getAttribute('aria-label') === label, 'Сведения · ' + rows[46].number);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), label);
    const after = await page.evaluate(() => document.activeElement.closest('tr').getBoundingClientRect().toJSON());
    assert.ok(after.height > 0 && Math.abs(after.y - before.y) < before.height, action + ' · позиция строки');
  }
  await page.locator('.table-wrap:visible').first().evaluate(el => { el.scrollTop = el.scrollHeight; });
  await number(59).waitFor({ state: 'visible' });
  assert.equal(await search.inputValue(), 'КП-');
  assert.deepEqual(errors, []);
});

for (const choice of ['Повторить', 'Сведения', 'Открыть карточку', 'Поиск', 'Свернуть']) {
  test('C357 · повтор второй страницы КП · ' + choice, async t => {
    const fail = Promise.withResolvers(), resume = Promise.withResolvers();
    let manual = false;
    const second = req => {
      const url = new URL(req.url());
      return url.pathname === '/api/offers' && url.searchParams.get('page') === '2';
    };
    const { page, search, errors } = await fixture(t, async route => {
      if (!manual) {
        await fail.promise;
        return route.fulfill({ status: 503, json: { message: 'Вторая страница недоступна' } });
      }
      await resume.promise;
      return route.fallback();
    });
    const wrap = page.locator('.table-wrap:visible').first();
    const button = name => page.getByRole('button', { name, exact: true });
    const toggle = button('Сведения · ' + rows[22].number);
    const open = button('Открыть карточку');
    const labels = () => wrap.locator('.registry-toggle').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
    const expected = rows.map(r => 'Сведения · ' + r.number);
    const position = () => toggle.evaluate(el => [el.closest('.table-wrap').scrollTop, el.getBoundingClientRect().y]);
    const automatic = page.waitForRequest(second);
    await wrap.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await automatic;
    await toggle.click();
    await open.waitFor();
    fail.resolve();
    await button('Повторить').waitFor();
    assert.deepEqual(await labels(), expected.slice(0, 25));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

    // Задерживаем ответ повтора, чтобы успеть изменить выбор пользователя.
    manual = true;
    const retry = page.waitForRequest(second);
    await button('Повторить').press('Enter');
    await retry;
    if (choice === 'Свернуть') await button(choice).click();
    if (choice === 'Сведения') await toggle.focus();
    if (choice === 'Открыть карточку') await open.focus();
    if (choice === 'Поиск') await search.focus();
    const focused = choice === 'Поиск' ? search : choice === 'Открыть карточку' ? open : toggle;
    const before = await position();
    resume.resolve();
    await button(expected[49]).waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.deepEqual(await labels(), expected.slice(0, 50));
    assert.equal(await toggle.getAttribute('aria-expanded'), String(choice !== 'Свернуть'));
    assert.equal(await wrap.locator('.registry-preview').count(), choice === 'Свернуть' ? 0 : 1);
    assert.equal(await focused.evaluate(el => el === document.activeElement), true);
    assert.ok((await position()).every((v, i) => Math.abs(v - before[i]) < 2));
    assert.deepEqual(errors, []);
  });
}
