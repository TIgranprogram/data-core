// C377. MAX хранит переписку, эта очередь — только локальные оригиналы.
// Граница скачивания и подтверждение договора на сайте независимы.
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { exists, jsonAtomic, lock, MAX_BYTES, readJson, sha256, uid } from './store.mjs';
import { matchingDownload } from './max-invoices.mjs';

const group = 'Заказы СпортИН-ЮГ 2026';
const data = path.join(process.env.LOCALAPPDATA || homedir(), 'DataCore');
const queue = path.join(data, 'Договоры MAX');
const journal = root => path.join(root, 'queue.json');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const filename = value => typeof value === 'string' && /^[^\\/\x00-\x1f]{1,250}\.xlsx$/iu.test(value);
const invalid = () => Error('Нарушена целостность очереди договоров MAX. Требуется сверка.');

async function readQueue(root) {
  const dir = await exists(root);
  if (dir && !dir.isDirectory()) throw invalid();
  const file = journal(root);
  const stat = await exists(file);
  if (!stat) return { version: 1, group, checkpoint: [], entries: [], pending: [] };
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw invalid();
  const db = await readJson(file);
  const valid = row => row && digest(row.hash) && digest(row.key) && filename(row.name);
  if (db?.version !== 1 || db.group !== group || !digest(db.chat)
      || !Array.isArray(db.checkpoint) || db.checkpoint.length > 4 || !db.checkpoint.every(digest)
      || ![db.entries, db.pending].every(rows => Array.isArray(rows) && rows.every(valid))
      || !db.checkpoint.every(key => db.entries.some(row => row.key === key))) throw invalid();
  return db;
}

async function original(root, hash) {
  if (!digest(hash)) throw invalid();
  const file = path.join(root, hash + '.xlsx');
  const stat = await exists(file);
  if (!stat?.isFile() || stat.size > MAX_BYTES) throw invalid();
  const bytes = await fs.readFile(file);
  if (sha256(bytes) !== hash || !bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))) throw invalid();
  return bytes;
}

export async function listOrderFiles(root = queue) {
  const { entries } = await readQueue(root);
  const keys = new Map(), conflicts = new Set();
  for (const {key,hash} of entries) {
    if (keys.has(key) && keys.get(key) !== hash) {
      conflicts.add(hash);
      conflicts.add(keys.get(key));
    }
    keys.set(key,hash);
  }
  return [...new Map(entries.map(({ hash, name }) =>
    [hash, { hash, name, ...(conflicts.has(hash) ? {conflict:true} : {}) }])).values()];
}

export async function readOrderFile(hash, root = queue) {
  if (!(await readQueue(root)).entries.some(row => row.hash === hash)) throw invalid();
  return original(root, hash);
}

// Подтверждение на сайте и обновление списка оригиналов не пересекаются:
// в незавершённой части обхода могла остаться другая редакция договора.
export async function lockOrderQueue(root = queue) {
  const release = await lock(root);
  try {
    const db = await readQueue(root);
    if (db.incomplete || db.pending.length) throw Error('Повторите незавершённое получение заказов из MAX.');
    return release;
  } catch (error) {
    await release();
    throw error;
  }
}

async function keep(root, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES || !bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))) {
    throw Error('MAX вернул неподходящий файл. Нужен Excel .xlsx до 20 МБ.');
  }
  const hash = sha256(bytes);
  const target = path.join(root, hash + '.xlsx');
  if (!await exists(target)) {
    const temp = path.join(root, uid() + '.tmp');
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await fs.rename(temp, target);
  }
  await original(root, hash);
  return hash;
}

// До записи границы файлы удерживаются в pending. Сбой не заменяет прошлую
// границу и не отдаёт в Пульт незавершённый проход. Устойчивый ID позволяет
// повторить только недостающее. Имя само по себе никогда не является ID.
export async function collectOrders(source, root = queue) {
  const unlock = await lock(root);
  try {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const db = await readQueue(root);
    if (!digest(source.chat) || (db.chat && db.chat !== source.chat)) throw Error('Открыт другой чат MAX.');
    db.chat = source.chat;
    db.incomplete = true;
    await jsonAtomic(journal(root), db);
    const stored = [...db.entries, ...db.pending];
    const known = new Set(stored.map(row => row.key));
    const hashes = new Set(stored.map(row => row.hash));
    const total = new Set(db.entries.map(row => row.hash)).size;
    for (const hash of hashes) await original(root, hash);
    const head = [], recent = [];
    let ending, previous = [], anchorSize;
    for await (const view of source.views()) {
      if (view.chat !== db.chat) throw Error('Изменилась группа MAX.');
      const keys = view.cards.map(card => card.key);
      if (new Set(keys).size !== keys.length) throw Error('Не удалось однозначно различить вложения MAX.');
      // Список упорядочен от новых к старым. Если ID недоступен, граница
      // требует четырёх последовательных разных карточек, иначе читаем дальше.
      if (!anchorSize && keys.length) anchorSize = view.cards[0].stable ? 1 : 4;
      const stop = db.checkpoint.length ? keys.findIndex((_, i) =>
        db.checkpoint.every((key, j) => keys[i + j] === key)) : -1;
      // MAX добавляет старые сообщения сверху. Их высота изменяет координаты
      // всех видимых строк. Сшиваем соседние окна по общей последовательности.
      const start = previous.indexOf(keys[0]);
      let overlap = 0;
      if (start >= 0) {
        while (overlap < keys.length && previous[start + overlap] === keys[overlap]) overlap++;
      }
      for (const [index, card] of view.cards.entries()) {
        const { key, name, stable } = card;
        if (!digest(key) || !filename(name)) throw Error('Не удалось проверить имя вложения Excel.');
        if (head.length < anchorSize && !head.includes(key)) head.push(key);
        if (stop >= 0 && key === keys[stop]) { ending = 'checkpoint'; break; }
        if (index < overlap) continue;
        recent.push(key);
        if (recent.length > db.checkpoint.length) recent.shift();
        if (db.checkpoint.length && db.checkpoint.every((part, i) => part === recent[i])) {
          ending = 'checkpoint';
          break;
        }
        if (stable && known.has(key)) continue;
        const hash = await keep(root, await card.download());
        if (!db.pending.some(row => row.key === key && row.hash === hash)
            && !db.entries.some(row => row.key === key && row.hash === hash)) {
          db.pending.push({ key, hash, name });
          await jsonAtomic(journal(root), db);
        }
        known.add(key);
        hashes.add(hash);
      }
      previous = keys;
      if (ending || view.top) { ending ||= 'top'; break; }
    }
    if (!ending || !head.length) throw Error('История MAX не подтверждена. Граница осталась прежней.');
    await source.verify();
    if (ending === 'checkpoint' && head.length < anchorSize) {
      for (const key of db.checkpoint) if (!head.includes(key) && head.length < anchorSize) head.push(key);
    }
    db.checkpoint = head.length === anchorSize ? head : [];
    db.entries.push(...db.pending);
    db.pending = [];
    db.incomplete = false;
    await jsonAtomic(journal(root), db);
    return { added: hashes.size - total, total: hashes.size, ending };
  } finally { await unlock(); }
}

// Этот код выполняется в Edge. Перед кликом повторно проверяются группа,
// область истории и сама карточка, виртуальный список может заменить её.
function inspectPane(pane, { title, expected, click, route }) {
  const box = pane.getBoundingClientRect();
  const heading = title.getBoundingClientRect();
  if (!pane.isConnected || !title.isConnected || location.href !== route || !heading.width
      || heading.left < box.left - 10 || heading.top >= box.top || !box.height
      || title.textContent.trim() !== expected) throw Error('Не подтверждена открытая группа MAX.');
  const attr = (node, name) => node.closest('[data-' + name + ']')?.getAttribute('data-' + name) || '';
  const chat = attr(pane, 'chat-id') || attr(pane, 'group-id');
  const cards = [];
  const visible = node => {
    const rect = node.getBoundingClientRect();
    return rect.width && rect.height && rect.top < box.bottom && rect.bottom > box.top;
  };
  const rows = [...pane.querySelectorAll('.bubbleContent')].filter(visible);
  if (!rows.length) throw Error('Не удалось прочитать сообщения MAX.');
  for (const bubble of rows) {
    const files = [...bubble.querySelectorAll('.attaches button:has(.title)')];
    for (const [index, button] of files.entries()) {
      if (!visible(button)) continue;
      const name = button.querySelector('.title').textContent.trim();
      if (/\.xls$/iu.test(name)) throw Error('В группе есть старый формат .xls. Проверьте вложение.');
      if (!/\.xlsx$/iu.test(name)) continue;
      const groupId = attr(button, 'group-id'), chatId = attr(button, 'chat-id');
      if ((chat && (chatId || groupId) && chat !== (chatId || groupId))
          || (chatId && groupId && chatId !== groupId)) throw Error('Неоднозначная группа MAX.');
      const message = attr(button, 'message-id'), attachment = attr(button, 'attachment-id');
      // «Сегодня», «вчера» и счётчик прочтений меняются между обходами.
      const time = bubble.querySelector('time')?.dateTime
        || bubble.querySelector('.meta')?.textContent.match(/\b\d{1,2}:\d\d\b/u)?.[0];
      const info = button.querySelector('.info')?.textContent.replace(/^Скачать\s*·?\s*/iu, '').trim();
      const marker = JSON.stringify([groupId, chatId, message, attachment, index, name, time, info]);
      cards.push({ name, marker, stable: Boolean(message && attachment), y: button.getBoundingClientRect().top, button });
    }
    if (!files.length && /\.xlsx\b/iu.test(bubble.querySelector('.attaches')?.textContent || '')) {
      throw Error('Не опознана карточка Excel в MAX.');
    }
  }
  if (click) {
    const matches = cards.filter(card => card.marker === click);
    if (matches.length !== 1 || matches[0].button.disabled) throw Error('Вложение MAX изменилось до скачивания.');
    matches[0].button.click();
    return;
  }
  return {
    chat, top: pane.scrollTop <= 2 && !pane.querySelector('[aria-busy="true"]'),
    height: pane.scrollHeight, position: pane.scrollTop,
    cards: cards.sort((a, b) => b.y - a.y).map(({ name, marker, stable }) => ({ name, marker, stable })),
  };
}

export async function orderSource(page) {
  const chats = page.getByText(group, { exact: true }).filter({ visible: true });
  const folder = page.getByText('работ', { exact: true }).filter({ visible: true }).first();
  await chats.first().or(folder).first().waitFor({ timeout: 300000 });
  if (!await chats.count()) await folder.click({ timeout: 15000 });
  await chats.first().click({ timeout: 30000 });
  await chats.nth(1).waitFor({ timeout: 20000 });
  if (await chats.count() !== 2) throw Error('В MAX несколько групп с этим названием.');
  const pane = await page.locator('.history .scrollable:has(.bubbleContent)').filter({ visible: true }).elementHandle({ timeout: 15000 });
  const title = await chats.last().elementHandle();
  const route = page.url();
  if (new URL(route).origin !== 'https://web.max.ru') throw Error('Требуется страница MAX.');
  const inspect = click => pane.evaluate(inspectPane, { title, expected: group, route, click });
  // При открытии чата MAX может восстановить позицию в середине переписки.
  let bottom = 0;
  for (let i = 0; i < 16 && bottom < 3; i++) {
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(350);
    const settled = await pane.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2
      && !el.querySelector('[aria-busy="true"]'));
    bottom = settled ? bottom + 1 : 0;
  }
  if (bottom < 3) throw Error('Не удалось перейти к последним сообщениям MAX.');
  const channel = (await inspect()).chat;
  const chat = sha256(JSON.stringify([group, channel || new URL(route).pathname + new URL(route).hash]));
  async function verify() {
    const view = await inspect();
    if (channel !== view.chat) throw Error('Изменилась группа MAX.');
    return view;
  }
  async function download(card) {
    await verify();
    const [item] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000, predicate: d => matchingDownload(card.name, d.suggestedFilename()) }),
      inspect(card.marker),
    ]);
    try {
      const file = await item.path();
      if (!file || (await fs.stat(file)).size > MAX_BYTES) throw Error('Не удалось получить Excel до 20 МБ.');
      await verify();
      return await fs.readFile(file);
    } finally { await item.delete().catch(() => {}); }
  }
  async function* views() {
    let last, idle = 0;
    for (let i = 0; i < 5000; i++) {
      const view = await verify();
      const stamp = JSON.stringify(view);
      idle = stamp === last ? idle + 1 : 0;
      if (idle >= 4 && !view.top) throw Error('MAX остановил прокрутку до начала истории.');
      if (!idle || (idle >= 4 && view.top)) {
        const cards = view.cards.map(card => ({
          key: sha256(card.marker), stable: card.stable, name: card.name, download: () => download(card),
        }));
        yield { chat, top: view.top && idle >= 4, cards };
      }
      last = stamp;
      if (!view.top && view.position > 2) {
        // Виртуальная история может отменять программный сдвиг до первого
        // события колеса. При застое повторяем с перекрытием в том же окне.
        if (!idle) await pane.evaluate(el => el.scrollBy(0, -Math.max(32, el.clientHeight * 0.55)));
        else {
          const box = await pane.boundingBox();
          if (!box) throw Error('Область истории MAX недоступна.');
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(0, -Math.max(32, box.height * 0.45));
        }
      }
      await page.waitForTimeout(900);
    }
  }
  return { chat, verify, views };
}

async function main() {
  if (process.argv.length !== 2) throw Error('Запустите получение заказов MAX без параметров.');
  const { chromium } = await import('../design-checks/node_modules/playwright-core/index.mjs');
  const browser = await chromium.launchPersistentContext(path.join(data, 'MAX-счета'), {
    channel: 'msedge', chromiumSandbox: true, headless: false, acceptDownloads: true, viewport: null,
  });
  try {
    const page = await browser.newPage();
    await page.goto('https://web.max.ru/');
    console.log('Войдите в MAX. Оставьте видимым чат «' + group + '» в списке. Дождитесь окончания загрузки.');
    const result = await collectOrders(await orderSource(page));
    console.log('Загружено новых файлов — ' + result.added + '. В очереди — ' + result.total + '. Проверьте договоры в Пульте.');
  } finally { await browser.close(); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    const detail = error.message.split('\n')[0];
    console.error('Получение заказов остановлено. ' + (/^[А-ЯЁ]/u.test(detail) ? detail : 'Проверьте доступ к MAX, папку и профиль Edge. Повторите запуск.'));
    process.exitCode = 1;
  });
}
