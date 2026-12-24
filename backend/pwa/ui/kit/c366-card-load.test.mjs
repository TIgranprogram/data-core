import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../../tools/browser-path.mjs';

test('C366 · карточку и ссылки меняет только актуальный ответ', async t => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://card.test') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
    if (!url.pathname.endsWith('.js')) return route.abort();
    const body = await readFile(new URL('../..' + url.pathname, import.meta.url));
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.goto('https://card.test/');
  for (const mode of ['А → Б', 'А → Б → А', 'поздняя ошибка', 'закрытие']) {
    await t.test(mode, async () => {
      const result = await page.evaluate(async mode => {
        const { openCard } = await import('/ui/kit/card.js');
        let resolve, reject, first = true;
        const seen = [];
        const section = {
          id: 'test', title: 'Товар',
          get(id) {
            if (!first) return Promise.resolve({ id, article: id + '-40' });
            first = false;
            return new Promise((ok, fail) => { resolve = ok; reject = fail; });
          },
          card: {
            noHistory: true,
            heading: row => row.article,
            view: () => [],
            extra(row) {
              const link = document.createElement('a');
              link.href = '#stock?open=' + row.article;
              link.textContent = 'Склад';
              return link;
            },
          },
        };
        const handle = openCard(section, { id: 'A' }, { viewed: row => seen.push(row.article) });
        if (mode === 'закрытие') handle.close();
        else {
          await handle.load('B');
          if (mode === 'А → Б → А') await handle.load('A');
        }
        if (mode === 'поздняя ошибка') reject(new Error('Ошибка первого запроса'));
        else resolve({ id: 'A', article: 'A-20' });
        await new Promise(done => requestAnimationFrame(() => done()));
        const title = document.querySelector('.drawer h2')?.textContent;
        const href = document.querySelector('.drawer a[href^="#stock"]')?.getAttribute('href');
        handle.close();
        return { seen, title, href };
      }, mode);
      const seen = mode === 'закрытие' ? [] : mode === 'А → Б → А' ? ['B-40', 'A-40'] : ['B-40'];
      const title = seen.at(-1);
      assert.deepEqual(result, { seen, title, href: title && '#stock?open=' + title });
    });
  }
  await t.test('отставшая загрузка не повторяет startEdit и не сбрасывает прокрутку', async () => {
    const result = await page.evaluate(async () => {
      const { openCard } = await import('/ui/kit/card.js');
      let finish, ready;
      const held = new Promise(resolve => { ready = resolve; });
      const starts = [];
      const section = {
        id: 'list', title: 'Список', canEdit: () => true, form: {},
        get(id) {
          if (id !== 'A') return Promise.resolve({ id });
          return new Promise(resolve => { finish = resolve; ready(); });
        },
        card: {
          noHistory: true, heading: row => row.id, view: () => [],
          startEdit(row) { starts.push(row.id); return false; },
          extra() {
            const block = document.createElement('div');
            block.style.height = '1000px';
            return block;
          },
        },
      };
      const handle = openCard(section, { id: 'C' }, {});
      await new Promise(resolve => requestAnimationFrame(() => resolve()));
      const pending = handle.load('A');
      await held;
      await handle.load('B');
      const body = document.querySelector('.drawer-body');
      body.style.cssText = 'height:100px;overflow:auto';
      body.scrollTop = 90;
      finish({ id: 'A' });
      await pending;
      const scroll = body.scrollTop;
      handle.close();
      return { starts, scroll };
    });
    assert.deepEqual(result, { starts: ['C', 'B'], scroll: 90 });
  });
  assert.deepEqual(errors, []);
});
