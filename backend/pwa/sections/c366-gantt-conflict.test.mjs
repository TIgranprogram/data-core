import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const root = new URL('../', import.meta.url);
const origin = 'https://schedule.test';
const schedule = '/api/work-schedule';
const conflict = 'План изменился. Перенос не сохранён';

test('C366 · перенос шага в Ганте по заказам', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  for (const [scenario, theme] of [['409 + 400', 'dark'], ['409 + 200', 'light'], ['409 + поздний ответ', 'soft'], ['Успешный перенос', 'light']]) {
    await t.test(scenario, async sub => {
      const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 840 }, timezoneId: 'UTC' });
      const late = scenario.includes('поздний'), success = scenario === 'Успешный перенос';
      const calls = [], errors = [];
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      sub.after(async () => { release(); await page.close(); });
      page.setDefaultTimeout(7500);
      await page.clock.setFixedTime(new Date('2026-12-22T09:00:00Z'));
      const bar = {
        orderId: 'o1', productionNo: '51', orderNo: 'Д-74', incomeId: 'i1', planId: 'p1', stepId: 's1',
        productName: 'Стойка', partName: 'Опора', partRowId: 'r1', workTypeName: 'Резка',
        start: '2026-12-22', end: '2026-12-23', rev: 9, status: 'plan',
      };
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url()), path = url.pathname;
        if (url.origin !== origin) return route.abort();
        if (path === '/app/') {
          const index = await readFile(new URL('index.html', root), 'utf8');
          return route.fulfill({ contentType: 'text/html', body: index.match(/<link rel="stylesheet"[^>]+>/g).join('') + '<body></body>' });
        }
        if (path.startsWith('/api/')) {
          calls.push([req.method(), path, req.postDataJSON()]);
          if (req.method() === 'GET' && path === schedule) {
            if (url.searchParams.get('orderId') === 'o2') {
              return route.fulfill({ json: { bars: [{ ...bar, orderId: 'o2', stepId: 's2', productionNo: '52' }], people: [] } });
            }
            if (calls.length > 1) {
              await gate;
              if (scenario === '409 + 400') return route.fulfill({ status: 400, json: { message: 'Сверка недоступна' } });
            }
            return route.fulfill({ json: { bars: [bar], people: [] } });
          }
          if (req.method() === 'PATCH') {
            if (!success) return route.fulfill({ status: 409, json: { message: 'Конфликт версий' } });
            Object.assign(bar, { start: '2026-12-23', end: '2026-12-24', rev: 10 });
            return route.fulfill({ json: { bar, rev: 10 } });
          }
          return route.abort();
        }
        if (!/\.(js|css)$/.test(path)) return route.abort();
        return route.fulfill({ contentType: path.endsWith('js') ? 'text/javascript' : 'text/css',
          body: await readFile(new URL(path.replace(/^\/app\//, ''), root)) });
      });
      await page.goto(origin + '/app/#work?view=gantt&scale=day&date=2026-12-22');
      await page.evaluate(async theme => {
        document.documentElement.dataset.theme = theme;
        const { session } = await import('./core/api.js');
        session.user = { role: 'manager' };
        const { work } = await import('./sections/work.js');
        const { steps } = await import('./sections/work-schedule-shared.js');
        window.steps = steps;
        window.events = 0;
        window.addEventListener('data-changed', () => window.events++);
        const cfg = work.list.gantt;
        window.view = cfg.mount(cfg, work.list.path, { orderId: 'o1' }, {});
        document.body.replaceChildren(view.el);
      }, theme);
      const block = page.locator('button[data-bar="s1"]');
      await block.waitFor();
      const label = await block.getAttribute('aria-label');
      assert.match(label, /22.12.2026 — 23.12.2026/);
      const box = await block.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + box.width / 2, y, { steps: 6 });
      const waiting = page.waitForRequest(r => new URL(r.url()).pathname === schedule);
      await page.mouse.up();
      const reload = await waiting;
      // Сообщение проверяем ещё до ответа на повторное чтение.
      const toast = await page.locator('.toasts').innerText();
      if (late) {
        await page.evaluate(() => window.view.setQuery({ orderId: 'o2' }));
        await page.locator('button[data-bar="s2"]').waitFor();
      }
      release();
      await (await reload.response()).finished();
      if (late) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await block.count(), 0);
        assert.equal(await page.locator('button[data-bar="s2"]').count(), 1);
      } else if (scenario === '409 + 400') {
        await page.getByText('Повторить', { exact: false }).first().waitFor();
        assert.equal(await block.count(), 0);
      } else {
        await block.waitFor();
        assert.equal(await block.getAttribute('aria-label'), success ? label.replace('22.12.2026 — 23.12.2026', '23.12.2026 — 24.12.2026') : label);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(calls.map(c => c[0]), late ? ['GET', 'PATCH', 'GET', 'GET'] : ['GET', 'PATCH', 'GET']);
      assert.deepEqual(calls[1], ['PATCH', '/api/orderline-plans/p1/steps/s1', { start: '2026-12-23', rev: 9 }]);
      assert.equal(await page.evaluate(() => window.events), success ? 1 : 0);
      assert.deepEqual(await page.evaluate(() => [...window.steps.keys()]), [late ? 's2' : 's1']);
      if (success) assert.match(toast, /Шаг начнётся/);
      else {
        assert.equal(toast.trim(), conflict);
        assert.equal(await page.locator('.toasts .toast').getAttribute('data-tone'), 'warn');
        assert.doesNotMatch(await page.locator('.toasts').innerText(), /Гант обновлён|Шаг начнётся/);
      }
    });
  }
});
