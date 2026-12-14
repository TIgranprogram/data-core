import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import test from 'node:test';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

const origin = 'http://qa-c322-card.invalid';
const assets = new URL('../../', import.meta.url);
const task = { id: 'd1', title: 'Учебная скамья', code: 'D-322', seq: 322, status: 'work' };
const user = { id: 'qa', displayName: 'Учебный менеджер', role: 'manager', sections: ['design', 'work'] };
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

test('фокус карточки возвращается после смены адреса только на исходном экране', { timeout: 25000 }, async t => {
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const browserErrors = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  await page.addInitScript(user => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'synthetic');
    localStorage.setItem('dca_refresh', 'synthetic');
  }, user);
  let notifyDelete, releaseDelete;
  const deleteSent = new Promise(resolve => { notifyDelete = resolve; });
  const deleteReply = new Promise(resolve => { releaseDelete = resolve; });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/app/')) {
      const file = new URL(url.pathname.slice(5) || 'index.html', assets);
      if (!file.href.startsWith(assets.href)) return route.abort();
      try {
        return await route.fulfill({ contentType: mime[extname(file.pathname)] || 'text/html', body: await readFile(file) });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    if (req.method() === 'DELETE' && url.pathname === '/api/design-tasks/d1') {
      notifyDelete();
      await deleteReply;
      return route.fulfill({ json: { ok: true } });
    }
    if (req.method() !== 'GET') return route.fulfill({ status: 405 });
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: user });
    if (url.pathname === '/api/design-tasks/d1') return route.fulfill({ json: task });
    if (url.pathname === '/api/design-tasks' && url.searchParams.get('status')?.includes('work')) {
      return route.fulfill({ json: { items: [task], total: 1 } });
    }
    return route.fulfill({ json: { items: [], orders: [], total: 0 } });
  });

  const address = origin + '/app/#design?view=board&designOrder=order-322&status=all';
  const trigger = page.getByRole('region', { name: 'В работе', exact: true })
    .getByRole('group', { name: 'Открыть: ' + task.title });
  const drawer = page.getByRole('dialog').last();
  const menu = drawer.getByRole('button', { name: 'Ещё действия', exact: true });
  const drawn = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const scroll = () => trigger.evaluate(el => [scrollX, scrollY, el.closest('.col-body')?.scrollTop ?? 0]);
  const open = async () => {
    await trigger.focus();
    await page.keyboard.press('Enter');
    await menu.waitFor();
    const params = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
    assert.equal(params.get('orderId'), 'order-322');
    assert.equal(params.has('designOrder') || params.has('status'), false);
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    await drawn();
  };

  await page.goto(address);
  await trigger.waitFor();
  const before = await scroll();
  await open();
  await menu.click();
  await page.keyboard.press('Escape');
  assert.equal(await menu.evaluate(el => document.activeElement === el), true);
  assert.equal(await drawer.isVisible(), true);
  await close();
  assert.equal(await trigger.evaluate(el => document.activeElement === el), true);
  assert.deepEqual(await scroll(), before);

  await open();
  await trigger.evaluate(el => el.remove());
  await menu.focus();
  await close();
  assert.equal(await page.locator('main').evaluate(el => document.activeElement === el), true);

  await page.goto(address);
  await page.reload();
  await open();
  const nextSection = page.locator('a[href="#work"]').first();
  await nextSection.press('Enter');
  await page.waitForURL(/#work$/);
  await drawer.waitFor({ state: 'detached' });
  await drawn();
  assert.equal(await nextSection.evaluate(el => document.activeElement === el), true);
  assert.equal(await trigger.isVisible(), false);

  for (const side of ['down', 'up']) {
    await page.setViewportSize({ width: 1093, height: 614 });
    await page.evaluate(async side => {
      const { openPopMenu } = await import('/app/ui/kit/pop-menu.js');
      document.querySelector('#qa-pop-anchor')?.remove();
      const anchor = document.createElement('button');
      anchor.id = 'qa-pop-anchor';
      anchor.textContent = 'Учебное меню';
      Object.assign(anchor.style, { position: 'fixed', top: side === 'up' ? '450px' : '170px', left: '620px' });
      document.body.append(anchor);
      anchor.onclick = () => openPopMenu({ anchor, side, groups: [{ items: Array.from({ length: 30 }, (_, i) => ({
        label: 'Действие ' + (i + 1),
        onSelect: () => { anchor.dataset.selected = String(i + 1); },
      })) }] });
    }, side);
    const anchor = page.getByRole('button', { name: 'Учебное меню' });
    await anchor.click();
    const popup = page.getByRole('menu', { name: 'Меню', exact: true });
    const geometry = await popup.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, view: innerHeight, scrolls: el.scrollHeight > el.clientHeight };
    });
    assert.ok(geometry.top >= 7 && geometry.bottom <= geometry.view - 7);
    assert.equal(geometry.scrolls, true);
    const anchorBounds = await anchor.boundingBox();
    assert.ok(side === 'up' ? geometry.bottom <= anchorBounds.y : geometry.top >= anchorBounds.y + anchorBounds.height);
    await page.keyboard.press('End');
    const last = popup.getByRole('menuitem', { name: 'Действие 30', exact: true });
    assert.equal(await last.evaluate(el => document.activeElement === el), true);
    const receivesPointer = await last.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    assert.equal(receivesPointer, true);
    await last.click();
    assert.equal(await anchor.getAttribute('data-selected'), '30');
  }

  await page.goto(address);
  await open();
  await menu.click();
  await page.getByRole('menuitem', { name: /удалить/i }).click();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await deleteSent;
  await nextSection.press('Enter');
  await page.waitForURL(/#work$/);
  await drawer.waitFor({ state: 'detached' });
  releaseDelete();
  await page.getByText('Удалено', { exact: true }).waitFor();
  await drawn();
  assert.match(page.url(), /#work$/);
  assert.equal(await nextSection.evaluate(el => document.activeElement === el), true);
  assert.deepEqual(browserErrors, []);
});
