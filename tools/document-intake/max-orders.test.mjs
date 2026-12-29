import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from '../design-checks/node_modules/playwright-core/index.mjs';
import { lock, sha256 } from './store.mjs';
import { collectOrders, listOrderFiles, lockOrderQueue, orderSource, readOrderFile } from './max-orders.mjs';

const chat = sha256('chat');
const bytes = id => Buffer.from('PK\x03\x04' + id);
const sample = (id, value = id) => ({
  key: sha256(id), name: 'Заказ № 75.xlsx', stable: true,
  download: async () => bytes(value),
});

test('две версии одного вложения MAX не выдаются за чистые оригиналы', async t => {
  const root = await fixture(t);
  const entries = ['first','second'].map(value => ({key:sha256('one'),hash:sha256(bytes(value)),name:'Заказ № 75.xlsx'}));
  await fs.writeFile(path.join(root,'queue.json'),JSON.stringify({
    version:1,group:'Заказы СпортИН-ЮГ 2026',chat,checkpoint:[],entries,pending:[],incomplete:false,
  }));
  assert.deepEqual((await listOrderFiles(root)).map(x=>x.conflict),[true,true]);
});
const source = (...cards) => ({
  chat, verify: async () => {},
  async *views() { yield { chat, top: true, cards }; },
});
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Контракты МАКС '));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('Сбой не публикует часть прохода. Повтор начинает с пропуска, одна запись на SHA-256', async t => {
  const root = await fixture(t);
  const old = sample('old'), a = sample('A'), b = sample('B');
  await collectOrders(source(old), root);
  const failed = { ...a, download: () => { throw Error('Нет сети'); } };
  await assert.rejects(collectOrders(source(b, failed, old), root), /Нет сети/);
  await assert.rejects(lockOrderQueue(root), /незавершённое/);
  assert.deepEqual(await listOrderFiles(root), [{ hash: sha256(bytes('old')), name: old.name }]);
  await assert.rejects(readOrderFile(sha256(bytes('B')), root), /целостность/);
  b.download = old.download = () => assert.fail('Повторное скачивание');
  const retry = await collectOrders(source(b, a, old), root);
  const release = await lockOrderQueue(root);
  try { await assert.rejects(collectOrders(source(b), root), { code: 'BUSY' }); }
  finally { await release(); }
  assert.equal(retry.ending, 'checkpoint');
  assert.equal(retry.total, 3);
  assert.deepEqual(await readOrderFile(sha256(bytes('B')), root), bytes('B'));
  const repost = { ...sample('C', 'B'), name: 'Другое имя.xlsx' };
  const again = await collectOrders(source(repost, b, a, old), root);
  assert.equal(again.added, 0);
  assert.equal((await listOrderFiles(root)).length, 3);
  assert.equal((await fs.readdir(root)).filter(name => name.endsWith('.xlsx')).length, 3);
});

test('Отказ при подмене файла, группы, недоступном источнике, параллельном запуске и чужом формате', async t => {
  const root = await fixture(t);
  const row = sample('A');
  await assert.rejects(collectOrders({ ...source(), async *views() {} }, root), /не подтверждена/);
  await assert.rejects(collectOrders(source({ ...row, name: '../контракт.xlsx' }), root), /имя/);
  await assert.rejects(collectOrders(source({ ...row, download: async () => Buffer.from('Ошибка') }), root), /Excel/);
  const unlock = await lock(root);
  try { await assert.rejects(collectOrders(source(row), root), { code: 'BUSY' }); }
  finally { await unlock(); }
  await collectOrders(source(row), root);
  await assert.rejects(collectOrders({ ...source(row), chat: sha256('other') }, root), /другой чат/);
  await assert.rejects(collectOrders({ ...source(row), async *views() {
    yield { chat: sha256('other'), top: true, cards: [row] };
  } }, root), /Изменилась группа/);
  const file = (await listOrderFiles(root))[0];
  await fs.writeFile(path.join(root, file.hash + '.xlsx'), bytes('tampered'));
  await assert.rejects(readOrderFile(file.hash, root), /целостность/);
  await assert.rejects(collectOrders(source(row), root), /целостность/);
});

test('Без ID единственного совпадения имени недостаточно, повтор проходит до последовательности из четырёх', async t => {
  const root = await fixture(t);
  const cards = ['A', 'B', 'C', 'D'].map(id => ({ ...sample(id), name: id + '.xlsx', stable: false }));
  await collectOrders(source(...cards), root);
  for (const card of cards) card.download = () => assert.fail('Старая граница');
  const fresh = { ...sample('E'), name: 'A.xlsx', stable: false };
  assert.deepEqual(await collectOrders(source(fresh, ...cards), root), { added: 1, total: 5, ending: 'checkpoint' });
});

test('Граница на стыке экранов и завершение после повторной проверки заголовка', async t => {
  const root = await fixture(t);
  const cards = ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => ({
    ...sample(id), name: id + '.xlsx', stable: false, y: 600 - i * 75,
  }));
  const downloads = [];
  const shifted = (rows, height) => rows.map(card => ({
    ...card, y: card.y + height, download() { downloads.push(card.name); return card.download(); },
  }));
  const pages = { ...source(), async *views() {
    yield { chat, top: false, cards: shifted(cards.slice(0, 3), 0) };
    yield { chat, top: false, cards: shifted(cards.slice(1, 5), 620) };
    yield { chat, top: true, cards: shifted(cards.slice(3), 940) };
  } };
  assert.equal((await collectOrders(pages, root)).total, 6);
  assert.deepEqual(downloads, cards.map(card => card.name));
  cards[4].download = () => assert.fail('Прошли границу');
  assert.equal((await collectOrders(pages, root)).ending, 'checkpoint');
  const row = sample('fresh');
  await assert.rejects(collectOrders({
    ...source(row), verify: async () => { throw Error('Группа сменилась'); },
  }, root), /Группа сменилась/);
  assert.equal((await listOrderFiles(root)).length, 6);
  assert.equal((await collectOrders(source(row, ...cards), root)).total, 7);
});

test('CLI отклоняет аргументы до открытия браузера, включая запуск из каталога с пробелами и кириллицей', async t => {
  const cwd = await fixture(t);
  const script = fileURLToPath(new URL('./max-orders.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--apply'], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /без параметров/);
  assert.deepEqual(await fs.readdir(cwd), []);
});

test('Изолированный Edge. Видимые вложения, прокрутка, только Excel, одноимённые документы, повтор и смена группы', async t => {
  const root = await fixture(t);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ acceptDownloads: true });
  const title = 'Заказы СпортИН-ЮГ 2026';
  const bubble = (i, name = 'Заказ №75.xlsx') => '<div class="bubbleContent" data-message-id="' + i
    + '" style="height:80px"><div class="attaches"><button data-attachment-id="f' + i + '"'
    + ' onclick="take(this,' + i + ')"><span class="title">' + name + '</span><span class="info">Скачать</span></button></div></div>';
  const content = '<meta charset="utf-8"><aside>' + title + '</aside><main style="margin-left:200px"><header>' + title
    + '</header><div class="history" data-chat-id="88"><div class="scrollable" style="overflow:auto;height:220px">'
    + [1,2,3,4,5].map(i => bubble(i)).join('') + bubble(6, 'Счёт.pdf')
    + '</div></div></main><script>window.clicks=[]; function take(el,i){window.clicks.push(i);'
    + 'const a=document.createElement("a");a.href="data:application/octet-stream,PK%03%04"+i;'
    + 'a.download=el.querySelector(".title").textContent;a.click()}</script>';
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: content }));
  await page.context().setOffline(true);
  await page.goto('https://web.max.ru/fixture');
  await page.locator('.scrollable').evaluate(el => {
    // MAX удерживает положение до действия пользователя.
    el.scrollBy = () => {};
    el.addEventListener('wheel', () => { delete el.scrollBy; }, { once: true });
  });
  const result = await collectOrders(await orderSource(page), root);
  assert.equal(result.total, 5);
  assert.deepEqual(await page.evaluate(() => window.clicks), [5,4,3,2,1]);
  assert.equal((await collectOrders(await orderSource(page), root)).ending, 'checkpoint');
  assert.equal(await page.evaluate(() => window.clicks.length), 5);
  const stale = await orderSource(page);
  await page.locator('header').evaluate(el => { el.textContent = 'Другая группа'; });
  await assert.rejects(collectOrders(stale, root), /группа/);
});
