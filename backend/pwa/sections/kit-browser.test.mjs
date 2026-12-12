import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { chromium, selectors } from '../../../tools/design-checks/node_modules/playwright-core/index.mjs';
import { findBrowser } from '../../../tools/browser-path.mjs';

const origin = 'http://localhost:4316';
const assets = new URL('../', import.meta.url);
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.html': 'text/html' };
const empty = { items: [], total: 0 };
let browser;
selectors.setTestIdAttribute('data-kit-example');
before(async () => { browser = await chromium.launch({ executablePath: findBrowser(), headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, theme, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  t.after(() => page.close());
  const user = { id: 'kit-admin', role: 'admin', displayName: 'Учебный администратор', sections: ['desk', 'kit'] };
  const requests = [], errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  await page.addInitScript(({ user, theme }) => {
    localStorage.setItem('dca_user', JSON.stringify(user));
    localStorage.setItem('dca_access', 'local-fixture');
    localStorage.setItem('dca_refresh', 'local-fixture');
    localStorage.setItem('dc-theme', theme);
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => { throw new DOMException('Учебный отказ камеры', 'NotAllowedError'); },
    });
  }, { user, theme });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/app/version.json') return route.fulfill({ json: { v: 'c316' } });
    if (path.startsWith('/app/')) {
      const file = path.slice(5) || 'index.html';
      try {
        let body = await readFile(new URL(file, assets));
        if (file === 'sections/kit.js' && process.env.C316_KIT_NEGATIVE === '1') {
          const source = body.toString().replace(', cardMenuDemo(disposers)),', ', null),');
          assert.notEqual(source, body.toString(), 'Отрицательный контроль не изменил пример');
          body = Buffer.from(source);
        }
        return route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    }
    requests.push({ path, method: request.method() });
    return route.fulfill({ json: path === '/api/auth/me' ? user : empty });
  });
  await page.goto(origin + '/app/#kit');
  await page.getByRole('heading', { name: 'Эталоны', exact: true }).waitFor();
  return { page, requests, errors };
}

const sample = (page, name) => page.getByTestId(name);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const prefs = page => page.evaluate(() => Object.entries(localStorage)
  .filter(([name]) => /^(?:dc-ui|dc-recent|dca_recent|dc-notices|dc:recent|dc:filters:open:)/.test(name)).sort());

// Фиксируем живой результат в DOM. Заголовок, импорт и слово в пояснении сами по себе не принимаются.
const visibleExamples = [
  ['Интерактивная карта (atlasMap)', 'details'],
  ['Длинное действие на телефоне', 'button[data-k=button]'],
  ['Кнопки', 'button[data-k=button]'],
  [/^Кнопка-значок,/, '[data-k=segmented]'],
  [/^Шапка формы/, '[data-k=headbar]'],
  [/^Вкладки с прокруткой/, '[data-k=tabs]'],
  ['Артикул изделия', '[data-k=sku]'],
  ['Компактная группа реквизитов', '[data-k=readonlyGroup]'],
  ['Сворачиваемая секция', '[data-k=section]'],
  ['Блоки панели колонкой', '[data-k=stack] > [data-k=section]'],
  [/^Путеводитель/, '[data-k=guide]'],
  [/^Инфографика-подсказки/, '.g-mini'],
  [/^Карточка S \(\.tile\)/, '[data-k=card]'],
  [/^Карточка M \(\.tcard\)/, '[data-k=card]'],
  ['Карточка L (.db-order)', '[data-k=card]'],
  [/^Карточка: варианты/, '[data-k=card] table'],
  [/^Связи \(links/, '[data-k=links]'],
  [/^Ввод количества в таблице/, 'input'],
  [/^Папка с файлами/, '[data-k=folderTile]'],
  [/^Текст по источнику/, '[data-k=src]'],
  [/^Кому \/ под что/, '[data-k=targetPicker]'],
  [/^Подгрузка порциями/, 'table tbody tr'],
  [/^Полоса этапов/, '[data-k=stageBar]'],
  [/^Воронка с памятью/, '[data-k=funnel]'],
  [/^Окно просмотра PDF/, 'button[data-k=button]'],
  [/^Длинный текст/, '[data-k=clamp]'],
  [/^Строка \(\.k-row\)/, '[data-k=row]'],
  [/^Похожее/, '[data-k=similarBox]'],
  [/^Фото в строке/, '.mt-picbtn img'],
  ['Выбор (pick)', 'input'],
  [/^Левая панель фильтров/, '[data-k=filter]'],
  ['Фильтр (kit.filter)', 'button[aria-pressed]'],
  ['Бейджи', '[data-k=badge]'],
  ['Вкладки', '[data-k=tabs]'],
  ['Показатели', '[data-k=stats]'],
  ['Панель инструментов', '[data-k=toolbar]'],
  [/^Блок с отступами панели/, 'section.panel > [data-k=pad] [data-k=search]'],
  ['Доска · плотность normal', '[data-k=board] [data-k=card]'],
  ['Доска · плотность compact', '[data-k=board] [data-k=card]'],
  ['Доска · плотность pics', '[data-k=board] [data-k=card]'],
  [/^Доска с боковым/, '[data-k=board]'],
  [/^Доска: меню/, 'button[data-k=button]'],
  ['Таблица (table)', 'table tbody tr'],
  [/^Дерево в таблице/, 'table tbody tr'],
  ['Правая панель (panel)', '[data-k=panel]'],
  [/^Закреплённая полоса панели/, '[data-k=panel] button:disabled'],
  [/^Дочерний редактор справочника/, 'button[data-k=button]'],
  [/^Правая панель v2/, '[data-k=entityPanel]'],
  [/^Подсказка \(hint\)/, '.k-sample .hint'],
  [/^Колонки таблицы/, 'table td .pic'],
  [/^Карточка S: art,/, '[data-k=tileGrid] [data-k=card]'],
  [/^Карточка S: artCover/, '[data-k=tileGrid] [data-k=card]'],
  [/^Иконки типов/, 'img[src*="catalog-art/types/"]'],
  [/^Плитки типов/, '[data-k=tileGrid] [data-k=card]'],
  [/^Связанные поля и рисунки/, '[data-k="layout.related"]'],
  [/^Две колонки/, '[data-k="layout.cols"]'],
  [/^Группы каталога/, '.k-catalog-shelves'],
  [/^Посадочная/, '[data-k=landing]'],
  [/^Секция: fixed/, '[data-k=section]'],
  [/^Показатель-пилюля/, 'button[data-k=stat]'],
  [/^Вкладки-дни/, '[data-k=tabs]'],
  [/^Мини-график/, '[data-k=miniChart]'],
  [/^Столбики по месяцам/, '[data-k=miniChart]'],
  [/^Навигация \(navList/, '[data-k=navList]'],
  [/^Ряд фото/, '[data-k=photoStrip]'],
  [/^Карточка M fields/, '[data-k=card] [data-k=readonlyGroup]'],
  [/^Карточка L: шапка/, '[data-k=card] [data-k=tabs]'],
  [/^Вкладки панели/, '[data-k=tabs]'],
  [/^Боковые разделы/, 'button'],
  [/^Фото в карточке/, '.pgal-img'],
  [/^Обсуждение и фото/, '.dn-item'],
  [/^Информационная карточка/, '[data-k=infoCard]'],
  [/^Функциональная карточка/, '[data-k=nextCard]'],
  [/^Карточка предупреждения/, '[data-k=warnCard]'],
  [/^Меню «⋯» карточки/, 'button[aria-haspopup=menu]'],
  [/^Таблица позиций/, 'table tbody tr'],
  [/^Подвал карточки/, 'button'],
  [/^Карточка доски/, '.t-title'],
  [/^Выпадающий список/, 'select[data-k=select]'],
  [/^Кнопка выбора файла/, 'label[data-k=button]:has(input[type=file])'],
  [/^Отметка происхождения/, '.k-sample [data-k]'],
  [/^Строка поиска/, 'input'],
  [/^Поле ввода/, 'input'],
  [/^Ряд полей/, 'input'],
  [/^Планировщик цеха/, '[data-k=planner]'],
  [/^Планировщик деревом/, '[data-k=planner]'],
  ['Недавно открытые карточки', 'button[aria-haspopup=menu]'],
  [/^Пусто и ошибка/, '[data-k=failBlock]'],
  [/^Миниатюра позиции/, 'img.pic'],
  [/^Окна и меню/, 'button[aria-haspopup=menu]'],
  [/^Загрузка \(busyBlock/, '[data-k=busyBlock]'],
  [/^Подпись поля/, 'select'],
  [/^Данные списка/, 'table tbody tr'],
  [/^Форма в панели/, 'button'],
  [/^Карточка объекта \(screenCard\)$/, 'button'],
  [/^Фотографии формы/, '[data-k=photoField]'],
  [/^Мобильный рабочий экран/, '[data-k="mobile.screen"]'],
  [/^Мобильный сканер QR/, '[data-k="mobile.bigButton"]'],
];

async function shot(page, name) {
  const folder = process.env.C316_KIT_EVIDENCE;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' });
}

const visibleBlocks = page => page.locator('section[data-kit-example]:visible');

function fullyVisibleMenu(menu) {
  const rect = menu.getBoundingClientRect();
  const limits = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: innerHeight };
  for (let ancestor = menu.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    const box = ancestor.getBoundingClientRect();
    if (style.overflowX !== 'visible') {
      limits.left = Math.max(limits.left, box.left + ancestor.clientLeft);
      limits.right = Math.min(limits.right, box.left + ancestor.clientLeft + ancestor.clientWidth);
    }
    if (style.overflowY !== 'visible') {
      limits.top = Math.max(limits.top, box.top + ancestor.clientTop);
      limits.bottom = Math.min(limits.bottom, box.top + ancestor.clientTop + ancestor.clientHeight);
    }
  }
  const contained = (box, bounds) => box.left >= bounds.left - 1 && box.right <= bounds.right + 1
    && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
  if (!contained(rect, limits)) return ['Меню не вмещается в видимую область'];
  const clipped = [];
  for (const item of menu.querySelectorAll('[role=menuitem]')) {
    const text = document.createRange();
    text.selectNodeContents(item);
    if (![...text.getClientRects()].every(box => contained(box, limits) && contained(box, item.getBoundingClientRect()))) {
      clipped.push(item.textContent);
    }
  }
  return clipped;
}

for (const [theme, width] of [['light', 1440], ['light', 1024], ['dark', 1440], ['dark', 1024]]) {
  test('C316: живые эталоны · ' + theme + ' ' + width, { timeout: 35000 }, async t => {
    const { page, requests, errors } = await fixture(t, theme, width);
    const stored = await prefs(page);
    const absent = [];
    const checked = new Set();
    for (const [title, selector] of visibleExamples) {
      const example = sample(page, title);
      const count = await example.count();
      if (count !== 1) {
        absent.push(`${title}: найдено блоков ${count}`);
        continue;
      }
      checked.add(await example.getAttribute('data-kit-example'));
      await example.locator(selector).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 650 })
        .catch(() => absent.push(`${title}: отсутствует видимый элемент ${selector}`));
    }
    assert.deepEqual(absent, []);
    const callsBeforeActions = requests.length;
    const search = page.getByRole('textbox', { name: 'Поиск по эталонам', exact: true });
    const initialHash = new URL(page.url()).hash;
    const all = await visibleBlocks(page).count();
    assert.equal(all, checked.size, 'Каждый видимый образец проверяется отдельно');
    await search.fill('меню');
    await page.getByRole('heading', { name: 'Эталоны не найдены' }).waitFor({ state: 'hidden' });
    const menuExample = sample(page, /^Меню «⋯» карточки/);
    await page.waitForFunction(count => document.querySelectorAll('section[data-kit-example]:not([hidden])').length < count, all);
    await menuExample.getByRole('heading', { name: 'Меню «⋯» карточки', exact: true }).waitFor();
    await search.fill('fillCardMenu');
    await page.waitForFunction(() => document.querySelectorAll('section[data-kit-example]:not([hidden])').length === 1);
    assert.equal(await menuExample.isVisible(), true);
    await search.fill('нет-такого-эталона');
    await page.getByText('Эталоны не найдены', { exact: true }).waitFor();
    assert.equal(await visibleBlocks(page).count(), 0);
    await button(page, 'Очистить поиск').filter({ visible: true }).click();
    assert.equal(await visibleBlocks(page).count(), all);
    assert.equal(new URL(page.url()).hash, initialHash);
    await shot(page, 'showcase-' + theme + '-' + width);
    const map = sample(page, 'Интерактивная карта (atlasMap)');
    await map.locator('summary').click();
    await map.locator('section.atlas-map').waitFor();
    await map.locator('summary').click();
    const toggle = button(menuExample, 'Ещё действия');
    await menuExample.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await toggle.focus();
    await page.keyboard.press('Enter');
    const items = menuExample.getByRole('menuitem');
    await items.first().waitFor();
    assert.ok(await items.first().evaluate(node => document.activeElement === node));
    await page.keyboard.press('ArrowDown');
    assert.ok(await items.nth(1).evaluate(node => document.activeElement === node));
    assert.deepEqual(await menuExample.getByRole('menu').evaluate(fullyVisibleMenu), []);
    await shot(page, 'card-menu-' + theme + '-' + width);
    await page.keyboard.press('Escape');
    await items.first().waitFor({ state: 'hidden' });
    assert.ok(await toggle.evaluate(node => document.activeElement === node));
    await toggle.press('Enter');
    await items.first().press('Enter');
    assert.match(await menuExample.getByRole('status').innerText(), /ТР-4020/);
    assert.ok(await toggle.evaluate(node => document.activeElement === node));

    const overlay = sample(page, /^Окна и меню/);
    const dialogButton = button(overlay, 'Открыть диалог');
    await dialogButton.click();
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Комментарий', exact: true }) });
    const dialogMenuButton = button(dialog, 'Действия в диалоге');
    await dialogMenuButton.click();
    const dialogMenu = page.locator('.pm[role="menu"]');
    const firstAction = dialogMenu.getByRole('menuitem', { name: 'Показать остаток', exact: true });
    assert.ok(await firstAction.evaluate(node => document.activeElement === node));
    await page.keyboard.press('Escape');
    await dialogMenu.waitFor({ state: 'detached' });
    assert.ok(await dialogMenuButton.evaluate(node => document.activeElement === node));
    await dialog.getByRole('textbox').fill('');
    await button(dialog, 'Применить').click();
    await dialog.getByText('Впишите комментарий').waitFor();
    await shot(page, 'dialog-' + theme + '-' + width);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await dialogButton.evaluate(node => document.activeElement === node));
    await button(overlay, 'Открыть подтверждение').click();
    await page.getByRole('heading', { name: 'Снять отметку?', exact: true }).waitFor();
    await page.keyboard.press('Escape');

    const pdf = sample(page, /^Окно просмотра PDF/);
    await button(pdf, 'Открыть пример окна').click();
    const preview = page.locator('.modal [data-k=pdf-preview] iframe[src^="blob:"]');
    await preview.waitFor();
    const pdfUrl = await preview.getAttribute('src');
    const pdfHeader = await page.evaluate(async url => (await (await fetch(url)).text()).slice(0, 8), pdfUrl);
    assert.equal(pdfHeader, '%PDF-1.4');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });

    const recent = button(sample(page, 'Недавно открытые карточки'), 'Недавно открытые карточки');
    await recent.click();
    const historyMenu = page.locator('.pm-recent');
    await historyMenu.getByText('Труба профильная 40×20', { exact: true }).waitFor();
    await historyMenu.getByText('Очистить список', { exact: true }).click();
    await recent.click();
    await historyMenu.getByText('Здесь появятся карточки, которые вы откроете.', { exact: false }).waitFor();
    await page.keyboard.press('Escape');
    await historyMenu.waitFor({ state: 'hidden' });

    const formExample = sample(page, /^Форма в панели/);
    const formTrigger = button(formExample, 'Открыть учебную форму');
    await formTrigger.click();
    const drawer = page.locator('body > .drawer[role=dialog]');
    await drawer.getByText('Примечание к учёту', { exact: true }).waitFor();
    await drawer.locator('textarea').fill('Учебный результат');
    await button(drawer, 'Сохранить').click();
    await drawer.waitFor({ state: 'hidden' });
    assert.ok(await formTrigger.evaluate(node => document.activeElement === node));

    const screenExample = sample(page, /^Карточка объекта \(screenCard\)$/);
    const screenTrigger = button(screenExample, 'Открыть карточку объекта');
    await screenTrigger.click();
    await drawer.getByText('Уточните размещение', { exact: true }).waitFor();
    await drawer.getByText('ТР-4020', { exact: true }).waitFor();
    await button(drawer, 'Показать остаток').click();
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.ok(await screenTrigger.evaluate(node => document.activeElement === node));

    const board = sample(page, /^Доска: меню/);
    await button(board, 'Показать живой пример').click();
    await board.getByText('Ограждение', { exact: true }).waitFor();
    await board.getByText('Стойка', { exact: true }).waitFor();
    await shot(page, 'board-' + theme + '-' + width);
    const list = sample(page, /^Данные списка/);
    const bolt = list.getByRole('cell', { name: 'Болт М8×40', exact: true });
    const pipe = list.getByRole('cell', { name: 'Труба 40×20×2', exact: true });
    await bolt.waitFor();
    await list.getByRole('textbox').fill('Труба');
    await bolt.waitFor({ state: 'hidden' });
    await pipe.waitFor();
    assert.equal(new URL(page.url()).hash, '#kit');
    await button(list, 'Очистить поиск').click();
    await bolt.waitFor();
    await pipe.waitFor();
    const photo = sample(page, /^Фотографии формы/);
    await photo.locator('input[type=file]').setInputFiles({ name: 'образец.svg', mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#345"/></svg>') });
    const image = photo.locator('img[src^="blob:"]').first();
    await image.waitFor();
    await image.scrollIntoViewIfNeeded();
    const url = await image.getAttribute('src');
    await page.waitForFunction(source => [...document.images].some(el => el.src === source && el.complete && el.naturalWidth > 0), url);

    const rightEdge = await page.evaluate(() => ({
      width: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth,
    }));
    assert.ok(rightEdge.overflow <= rightEdge.width + 1, JSON.stringify(rightEdge));
    assert.deepEqual(errors, []);
    assert.deepEqual(requests.slice(callsBeforeActions), []);
    await page.evaluate(() => { location.hash = 'desk'; });
    await page.getByRole('heading', { name: 'Эталоны', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(async blob => { try { await fetch(blob); return false; } catch { return true; } }, url), true);
    await page.evaluate(() => { location.hash = 'kit'; });
    await page.getByRole('heading', { name: 'Эталоны', exact: true }).waitFor();
    assert.equal(await sample(page, /^Фотографии формы/).locator('img[src^="blob:"]').count(), 0);
    await button(sample(page, /^Доска: меню/), 'Показать живой пример').waitFor();
    await button(sample(page, /^Окна и меню/), 'Открыть диалог').click();
    await page.evaluate(() => { location.hash = 'desk'; });
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => location.hash === '#kit');
    await page.evaluate(() => {
      const input = document.querySelector('section[data-kit-example^="Строка поиска"] input');
      input.value = 'запоздавший поиск';
      input.dispatchEvent(new Event('input'));
      location.hash = 'desk';
    });
    await page.getByRole('heading', { name: 'Эталоны', exact: true }).waitFor({ state: 'hidden' });
    const ready = Date.now() + 330;
    await page.waitForFunction(deadline => Date.now() >= deadline, ready);
    assert.equal(await page.getByText('Поиск: запоздавший поиск', { exact: true }).count(), 0);
    assert.deepEqual(await prefs(page), stored);
    assert.equal(await page.locator('.modal-back, .pop-menu, body.detail-open').count(), 0);
    assert.deepEqual(errors, []);
    // С начала загрузки допустимы только чтения оболочки и страницы возврата.
    const shellReads = new Set([
      '/api/me/versions', '/api/messages/threads', '/api/notifications/unread',
      '/api/me/counters', '/api/auth/me', '/api/auth/me/desk',
    ]);
    assert.deepEqual(requests.filter(({ path, method }) => method !== 'GET' || !shellReads.has(path)), []);
  });
}
