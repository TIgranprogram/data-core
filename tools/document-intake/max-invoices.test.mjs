import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../design-checks/node_modules/playwright-core/index.mjs';
import { openRoot, sha256 } from './store.mjs';
import { keepDownload, scanGroup, openInvoiceGroup, maxMode } from './max-invoices.mjs';

test('MAX: полный обход и повтор исключают друг друга до открытия профиля', () => {
  for (const flag of ['--retry-only', '--retry']) {
    assert.throws(() => maxMode(['--full', flag]), /отдельно/);
    assert.throws(() => maxMode([flag, '--full']), /отдельно/);
    assert.equal(maxMode([flag]).retryOnly, true);
  }
  assert.equal(maxMode(['--full']).full, true);
  assert.equal(maxMode([]).full, false);
  for (const flag of ['--files-only', '--instances-only']) {
    assert.throws(() => maxMode([flag, '--full']), /отдельно/);
    assert.equal(maxMode([flag]).retryOnly, false);
  }
});

test('Загрузка через карточку, повтор после разбора и отказ при прерванной загрузке', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-max-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = await openRoot(root, { localized: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<aside>Другой чат</aside><main style="margin-left:200px"><header>Группа</header><div style="height:150px;overflow-y:auto"><div data-message-id="42"><p>Счёт.pdf</p><a download="Счёт.pdf" href="data:application/pdf,%25PDF-1.7">Скачать · 1 МБ</a></div></div></main>');
  assert.deepEqual(await scanGroup(page, 'Группа', draw => keepDownload(store, draw)), { found: 1, saved: 1, failed: 0 });
  const [name] = await fs.readdir(store.folders.inbox);
  assert.match(name, /Счёт.pdf$/);
  await fs.copyFile(path.join(store.folders.inbox,name), path.join(root,'processed.pdf'));
  const again = { suggestedFilename: () => 'Дубль.pdf', path: () => path.join(root,'processed.pdf') };
  assert.equal(await keepDownload(store, again), false);
  await fs.unlink(path.join(store.folders.inbox,name));
  assert.equal(await keepDownload(store, again), true);
  await assert.rejects(keepDownload(store, { ...again, path: () => null }), /не завершил/);
  assert.equal((await fs.readdir(store.folders.inbox)).length, 1);
});
import { collectNotes } from './max-context.mjs';

test('MAX: после таймаута A запоздалый файл не связывается с одноимённым B', async t => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<main style="margin-left:200px"><header>Группа</header>
    <div class="history" data-chat-id="-77"><div class="scrollable" style="height:150px;overflow:auto">
    <div class="message" data-message-id="m1"><div class="bubbleContent"><div class="attaches">
    <button data-attachment-id="A" onclick="window.clicked+='A'"><span class="title">Счёт.pdf</span><span class="info">Скачать</span></button>
    <button data-attachment-id="B" onclick="window.clicked+='B'"><span class="title">Счёт.pdf</span></button>
    </div></div></div></div></div></main><script>window.clicked=''</script>`);
  const wait = page.waitForEvent.bind(page);
  page.waitForEvent = (event, options) => wait(event, {...options, timeout:300});
  const saved = [], failed = [];
  const run = () => scanGroup(page, 'Группа', (_, name, origin) => saved.push(origin), undefined,
    name => failed.push(name));
  await assert.rejects(run(), /новом сеансе/);
  const late = wait('download', {timeout: 5000});
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.download = 'Счёт.pdf';
    a.href = 'data:application/pdf,%25PDF-A';
    a.click();
  });
  const download = await late;
  assert.equal(download.suggestedFilename(), 'Счёт.pdf');
  await download.delete();
  await assert.rejects(run(), /новом сеансе/);
  assert.equal(await page.evaluate(() => window.clicked), 'A');
  assert.deepEqual(failed, ['Счёт.pdf']);
  assert.deepEqual(saved, []);
});

test('MAX: одно имя и время не склеивают вложения, нет ID — оригинал остаётся на сверке', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-max-origin-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const store = await openRoot(root, {localized:true});
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const dir = path.join(root, '.intake', 'max-origins');
  const read = async () => Promise.all((await fs.readdir(dir)).map(async file =>
    JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'))));
  await page.setContent(`<main style="margin-left:200px"><header>Группа</header>
    <div class="history" data-chat-id="-77"><div class="scrollable" style="height:150px;overflow:auto">
    <div class="message" data-message-id="m1" data-index="11"><div class="bubbleContent">
    <div class="attaches">${['a1','a2',''].map(id =>
      `<button data-attachment-id="${id}" onclick="const a=document.createElement('a');a.download='Счёт.pdf';a.href='data:application/pdf,%25PDF-${id}';a.click()">
        <span class="title">Счёт.pdf</span></button>`).join('')}</div>
    </div></div></div></div></main>`);
  const errors = [];
  const summary = await scanGroup(page, 'Группа', (download, name, origin) =>
    keepDownload(store, download, undefined, origin), undefined, (_, reason) => errors.push(reason));
  assert.deepEqual(summary, {found:3, saved:2, failed:1});
  assert.match(errors[0], /идентификаторов MAX/);
  assert.equal((await fs.readdir(store.folders.inbox)).length, 3);
  const rows = await read();
  assert.equal(rows.length, 3);
  for (const id of ['a1','a2','']) {
    const row = rows.find(item => item.attachmentId === id);
    assert.equal(row.groupId, '-77');
    assert.equal(row.messageId, 'm1');
    assert.equal(row.sha256, sha256('%PDF-' + id));
    assert.equal(row.sourceId, id ? sha256(JSON.stringify(['MAX','-77','m1',id])) : null);
    assert.equal(row.state, id ? 'identified' : 'hold');
  }
  const first = rows.find(item => item.attachmentId === 'a1');
  const temp = path.join(root,'original.pdf');
  const again = () => keepDownload(store, {suggestedFilename: () => 'Счёт.pdf', path: () => temp}, undefined, first);
  await fs.writeFile(temp, '%PDF-a1');
  assert.equal(await again(), false);
  assert.deepEqual(await read(), rows);
  await fs.writeFile(temp, '%PDF-изменён');
  await assert.rejects(again(), /разные оригиналы/);
  const conflict = (await read()).find(item => item.attachmentId === 'a1');
  assert.equal(conflict.state, 'hold');
  assert.equal(conflict.sha256, first.sha256);
  assert.deepEqual(conflict.conflicts, [sha256('%PDF-изменён')]);
});

test('Подпись, ответ на файл и соседнее пояснение различаются', async t => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main><div class="bubbleContent"><div class="text">Для цеха</div></div><div class="bubbleContent"><div class="attaches"><button><span class="title">Счёт.pdf</span></button></div><div class="text">Объект: ДСО</div></div><div class="bubbleContent"><div class="link"><span class="detail">Счёт.pdf</span></div><div class="text">Оплачено</div></div></main>');
  const notes = await page.locator('main').evaluate(collectNotes);
  assert.deepEqual(notes.map(n=>[n.kind,n.text]), [['caption','Объект: ДСО'],['nearby','Для цеха'],['reply','Оплачено']]);
});

import { historyBoundary, matchingDownload, namedSources } from './max-invoices.mjs';

test('Контрольная точка требует последовательности разных устойчивых сообщений', () => {
  const rows = Array.from({length:4}, (_, i) => ({visible:true, author:'Бухгалтер', time:'11:10', text:'сообщение ' + i,
    files: i % 2 === 0 ? ['Счёт за оборудование № ' + i + '.pdf'] : []}));
  const anchor = historyBoundary(rows).next;
  assert.equal(anchor.length, 4);
  assert.ok(historyBoundary([...rows,{...rows[0],text:'Новое пояснение'}],anchor).seen);
  assert.equal(historyBoundary(rows.toReversed(),anchor).seen,false);
  assert.equal(historyBoundary(rows.map(row=>({...row,files:[]}))).next,undefined);
});

test('Сопоставление скачивания исключает другой счёт; новый ответ видит ранее принятый оригинал', async t => {
  assert.ok(matchingDownload('Счет Строй.pdf','Счет Строй.pdf'));
  assert.ok(!matchingDownload('Счёт № 1.pdf','Счёт № 2.pdf'));
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dc-max-previous-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const folder=path.join(root,'.max-invoices');
  await fs.mkdir(folder);
  const hash='9'.repeat(64);
  await fs.writeFile(path.join(folder,hash+'.json'),JSON.stringify({groups:['Первая'],name:'Старое имя.pdf',sources:{'Первая':['Счёт № 2.pdf']}}));
  assert.deepEqual([...(await namedSources({root},'Первая')).get('Счёт № 2.pdf')],[hash]);
  assert.equal((await namedSources({root},'Другая')).size,0);
});

test('Пустая очередь повторов сохраняет сообщения и пропускает скачивание', async t => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<aside></aside><main style="margin-left:200px"><header>Группа</header><div class="history"><div class="scrollable" style="height:150px;overflow:auto"><div class="message"><div class="bubbleContent"><span class="text">Аванс на объект</span><span class="attaches"><button><span class="title">Счёт.pdf</span></button></span></div></div></div></div></main>');
  const rows=[];
  const options={only:new Set(),messages:batch=>rows.push(...batch)};
  const result=await scanGroup(page,'Группа',()=>assert.fail(),undefined,undefined,options);
  assert.equal(result.found,0);
  assert.equal(options.ending,'top');
  assert.ok(rows.some(row=>row.text==='Аванс на объект' && row.files.includes('Счёт.pdf')));
});

test('Переход между группами MAX дожидается папки работ, при видимом чате не переключает папку', async t => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const group = 'СПОРТИН-ЮГ счета 2026';
  for (const direct of [false, true]) {
    await page.setContent('<button id="other">Другой чат</button><button id="folder" hidden>работ</button><button id="chat" hidden></button><header></header>');
    await page.evaluate(({group, direct}) => {
      const chat = document.querySelector('#chat'), folder = document.querySelector('#folder');
      chat.textContent = group;
      document.querySelector('#other').onclick = () => document.body.dataset.other = '1';
      folder.onclick = () => {
        folder.dataset.clicked = '1';
        setTimeout(() => { chat.hidden = false; }, 70);
      };
      chat.onclick = () => { document.querySelector('header').textContent = group; };
      setTimeout(() => { folder.hidden = false; chat.hidden = !direct; }, 180);
    }, {group,direct});
    await openInvoiceGroup(page,group);
    assert.equal(await page.locator('#folder').getAttribute('data-clicked'),direct ? null : '1');
    assert.equal(await page.locator('body').getAttribute('data-other'),null);
    assert.equal(await page.locator('header').textContent(),group);
  }
  await assert.rejects(openInvoiceGroup(page,'Другой чат'),/Неизвестная группа/);
});
