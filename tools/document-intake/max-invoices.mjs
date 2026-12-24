import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { arrivalsOf, exists, jsonAtomic, lock, MAX_BYTES, openRoot, readJson, readOriginal, sha256 } from './store.mjs';
import { auditMaxFiles, checkSelectedInstances } from './max-files-audit.mjs';
import { auditMaxMessages } from './max-semantic.mjs';

import { collectNotes } from './max-context.mjs';

const groups = ['СПОРТСТРОЙЮГ счета 2026', 'СПОРТИН-ЮГ счета 2026'];
const formats = /\.(pdf|xlsx?)$/iu;
function queueMissing(audit, retry) {
  const recoverable = new Set(['отсутствует локальная квитанция','группа не подтверждена','оригинал отсутствует или изменился']);
  for (const row of audit.rows) if (recoverable.has(row.state)) retry.set(row.name,row.state);
}

// Отдельная локальная квитанция на вложение. Одинаковые байты могут прийти в разных сообщениях.
async function saveOrigin(store, origin, hash) {
  const { group, groupId, messageId, attachmentId } = origin;
  const ids = [groupId, messageId, attachmentId];
  const complete = ids.every(id => typeof id === 'string' && /^[\w:-]{1,160}$/.test(id));
  const sourceId = complete ? sha256(JSON.stringify(['MAX', ...ids])) : null;
  const folder = path.join(store.root, '.intake', 'max-origins');
  await fs.mkdir(folder, {recursive: true, mode: 0o700});
  const key = sourceId ?? 'hold-' + sha256(JSON.stringify([group, ...ids, hash]));
  const file = path.join(folder, key + '.json');
  const prior = await readJson(file);
  const conflicts = new Set(prior?.conflicts || []);
  if (prior && prior.sha256 !== hash) conflicts.add(hash);
  const state = complete && !conflicts.size ? 'identified' : 'hold';
  await jsonAtomic(file, {source:'MAX', group, groupId, messageId, attachmentId, sourceId,
    sha256: prior?.sha256 || hash, conflicts: [...conflicts], state});
  if (!complete) throw Error('Нет подтверждённых идентификаторов MAX. Оригинал сохранён для сверки.');
  if (conflicts.size) throw Error('Одному вложению MAX соответствуют разные оригиналы. Требуется сверка.');
}

export async function keepDownload(store, download, record, origin) {
  const name = path.win32.basename(download.suggestedFilename());
  if (!formats.test(name)) throw Error('Получен файл с неожиданным расширением.');
  const source = await download.path();
  if (!source) throw Error('Браузер не завершил загрузку.');
  const { size } = await fs.stat(source);
  if (!size || size > MAX_BYTES) throw Error('Размер файла вне диапазона разбора (до 20 МБ).');
  const bytes = await fs.readFile(source);
  const hex = bytes.subarray(0, 8).toString('hex');
  const valid = /\.pdf$/i.test(name) ? bytes.subarray(0, 1024).includes('%PDF-')
    : /\.xlsx$/i.test(name) ? hex.startsWith('504b0304') : hex === 'd0cf11e0a1b11ae1';
  if (!valid) throw Error('Содержимое файла не соответствует расширению.');
  const hash = sha256(bytes);
  const ledger = path.join(store.root, '.max-invoices');
  await fs.mkdir(ledger, { recursive: true });
  async function done(saved) {
    record?.(hash);
    if (origin) await saveOrigin(store, origin, hash);
    return saved;
  }
  const receipt = path.join(ledger, hash + '.json');
  const release = await lock(store.root);
  try {
    const prior = await readJson(receipt);
    const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/gu, '_');
    const ext = path.extname(safe);
    const target = path.join(store.folders.inbox, 'MAX-' + hash.slice(0, 16) + '-' + safe.slice(0, -ext.length).slice(0, 120) + ext);
    if (await exists(target)) {
      if (sha256(await fs.readFile(target)) !== hash) throw Error('Сохранённый оригинал изменён. Требуется сверка.');
      if (!prior) await jsonAtomic(receipt, {name,size});
      return await done(false);
    }
    if (prior) {
      const prefix = 'MAX-' + hash.slice(0,16) + '-';
      const alternate = (await fs.readdir(store.folders.inbox)).find(file => file.startsWith(prefix));
      if (alternate && sha256(await fs.readFile(path.join(store.folders.inbox,alternate))) === hash) return await done(false);
      for (const arrival of await arrivalsOf(store)) {
        if (arrival.hash !== hash && !arrival.name.startsWith(prefix)) continue;
        if (sha256(await readOriginal(store,arrival)) === hash) return await done(false);
      }
    }
    {
      const temp = path.join(ledger, hash + '.part');
      await fs.writeFile(temp, bytes);
      await fs.rename(temp, target);
    }
    await jsonAtomic(receipt, prior || { name, size });
    return await done(true);
  } finally { await release(); }
}

// Отпечаток не зависит от порядка виртуальных элементов и позиции прокрутки.
function visibleMessages(pane) {
  const viewport = pane.getBoundingClientRect();
  return [...pane.querySelectorAll('.bubbleContent')].map(bubble => {
    const rect = bubble.getBoundingClientRect();
    return {
      messageId: bubble.closest('[data-message-id]')?.getAttribute('data-message-id') || '',
      author: bubble.querySelector('.header .name')?.textContent.trim() || '',
      time: bubble.querySelector('time')?.dateTime || bubble.querySelector('.meta')?.textContent.trim() || '',
      text: [...bubble.children].filter(el => el.classList.contains('text')).map(el => el.innerText.trim()).join('\n'),
      quote: bubble.querySelector('.link .detail, .link .mark .text:last-child')?.textContent.trim() || '',
      files: [...bubble.querySelectorAll('.attaches button .title')].map(el => el.textContent.trim()),
      visible: rect.bottom > viewport.top && rect.top < viewport.bottom
    };
  }).filter(row => row.text || row.files.length || row.quote);
}

const fingerprint = ({messageId, author, time, text, quote, files}) =>
  sha256(JSON.stringify([messageId, author, time, text, quote, files]));

export function historyBoundary(rows, previous) {
  const keys = rows.map(fingerprint);
  let next;
  for (let index = rows.length - 4; index >= 0; index--) {
    const window = rows.slice(index,index + 4);
    if (!window[0].visible || new Set(keys.slice(index,index+4)).size < 4) continue;
    const files = new Set(window.flatMap(row => row.files).filter(name => formats.test(name) && name.length > 15));
    if (!window.every(row => row.messageId) && files.size < 2) continue;
    next = keys.slice(index,index+4);
    break;
  }
  const seen = Array.isArray(previous) && previous.length === 4 && rows.some((row, index) =>
    row.visible && previous.every((key, offset) => keys[index + offset] === key));
  return {next, seen};
}

async function messageLog(file, group) {
  const known = new Set();
  if (await exists(file)) {
    const lines = (await fs.readFile(file,'utf8')).split('\n');
    // После аварии отбросить только незавершённую последнюю строку.
    const tail = lines.pop();
    if (tail) {
      const stat = await fs.stat(file);
      await fs.truncate(file, stat.size - Buffer.byteLength(tail));
    }
    for (const line of lines) if (line) known.add(JSON.parse(line).key);
  }
  return async rows => {
    const batch = [];
    for (const row of rows) {
      for (const filename of row.files.length ? row.files : ['']) {
        const key = sha256(fingerprint(row) + '/' + filename);
        if (known.has(key)) continue;
        known.add(key);
        batch.push(JSON.stringify({key, group, text:row.text, file:filename, quote:row.quote, time:row.time, author:row.author}));
      }
    }
    if (batch.length) await fs.appendFile(file, batch.join('\n') + '\n', {mode:0o600});
  };
}

export async function namedSources(store, group) {
  const folder = path.join(store.root,'.max-invoices');
  const hashes = new Map();
  if (!await exists(folder)) return hashes;
  for (const name of await fs.readdir(folder)) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const receipt = await readJson(path.join(folder,name));
    if (!receipt.groups?.includes(group)) continue;
    for (const source of [receipt.name, ...(receipt.sources?.[group] || [])]) {
      if (!source) continue;
      if (!hashes.has(source)) hashes.set(source,new Set());
      hashes.get(source).add(name.slice(0,64));
    }
  }
  return hashes;
}

export function matchingDownload(expected, actual) {
  const clean = value => value.normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/gu,'_').replace(/[. ]+$/u,'').trim().toLocaleLowerCase('ru-RU');
  return clean(expected) === clean(actual);
}

// Выполняется в браузере. Виртуальная строка MAX могла сменить содержимое до клика.
function attachmentIds(el, expected) {
  const attr = name => el.closest('[' + name + ']')?.getAttribute(name) || '';
  const groupId = attr('data-group-id'), chatId = attr('data-chat-id');
  const ids = {
    groupId: groupId && chatId && groupId !== chatId ? '' : groupId || chatId,
    messageId: attr('data-message-id'),
    attachmentId: attr('data-attachment-id'),
  };
  if (expected) {
    const title = el.closest('.attaches button')?.querySelector('.title')?.textContent.trim();
    if (!el.isConnected || (title && title !== expected.name)
      || Object.keys(ids).some(k => ids[k] !== expected.ids[k])) throw Error('Вложение MAX изменилось до скачивания.');
    el.click();
  }
  return ids;
}

// Событие download не несёт ID сообщения. После сбоя запоздалый файл может
// совпасть по имени со следующим, даже при переходе к другой группе.
const unsafeDownloads = new WeakSet();
const restartRequired = 'Загрузка MAX не подтверждена. Повторите обход в новом сеансе.';

async function takeDownload(page, element, name, ids) {
  const wait = page.waitForEvent('download', {
    timeout: 20000,
    predicate: file => matchingDownload(name, file.suggestedFilename()),
  });
  const [download] = await Promise.all([wait, element.evaluate(attachmentIds, { name, ids })]);
  return download;
}

// Историю читаем только через видимые карточки и штатную кнопку скачивания MAX.
export async function scanGroup(page, group, save, collect = () => {}, failure = () => {}, options = {}) {
  if (unsafeDownloads.has(page)) throw Error(restartRequired);
  const title = page.getByText(group, { exact: true }).last();
  await title.waitFor({ timeout: 12000 });
  await page.locator('.message').first().waitFor({ state: 'attached', timeout: 8000 }).catch(() => {});
  const view = await title.evaluateHandle(el => {
    const history = document.querySelector('.history .scrollable:has(.bubbleContent)');
    if (history) return history;
    let node = el.parentElement;
    while (node && node !== document.body) {
      const panels = [...node.querySelectorAll('*')].filter(x => x.clientHeight > 90 &&
        ['auto', 'scroll'].includes(getComputedStyle(x).overflowY));
      if (panels.length) return panels.sort((a,b) => b.clientWidth - a.clientWidth)[0];
      node = node.parentElement;
    }
    return null;
  });
  const pane = view.asElement();
  if (!pane || !(await pane.evaluate(el => el.getBoundingClientRect().left > 0))) throw Error('Не найдена область истории выбранной группы.');
  const url = page.url();
  if (options.messages) {
    // MAX может открыть сохранённую позицию посередине чата. Начинать с последних сообщений.
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(600);
  }
  const stable = new Set();
  let failed = 0, idle = 0, found = 0, saved = 0;
  for (;;) {
    if (page.url() !== url || !await title.isVisible()) throw Error('Открытая группа изменилась.');
    let reached = false;
    if (options.messages) {
      const rows = await pane.evaluate(visibleMessages);
      await options.messages(rows);
      const boundary = historyBoundary(rows, options.previous);
      if (boundary.next && !options.head) options.head = boundary.next;
      reached = boundary.seen;
    }
    await collect(await pane.evaluate(collectNotes));
    const selected = await pane.evaluateHandle((el, names) => {
      const viewport = el.getBoundingClientRect(), only = names && new Set(names);
      return [...el.querySelectorAll('.attaches button:has(.title)')].filter(button => {
        const rect = button.getBoundingClientRect();
        const name = button.querySelector('.title').textContent.trim();
        return (!only || only.has(name)) && rect.bottom >= viewport.top - 60 && rect.top <= viewport.bottom + 60;
      });
    }, options.only ? [...options.only] : null);
    const native = [...(await selected.getProperties()).values()].map(h => h.asElement()).filter(Boolean);
    await selected.dispose();
    const handles = native.length || options.messages ? native : await pane.$$('text=/^Скачать(?:\\s|·|$)/i');
    for (const button of handles) {
      const info = await button.evaluate(el => {
        const scroll = el.closest('.scrollable');
        if (scroll) {
          const card = el.getBoundingClientRect(), viewport = scroll.getBoundingClientRect();
          if (card.bottom < viewport.top - 60 || card.top > viewport.bottom + 60) return null;
        }
        const attachment = el.closest('.attaches button');
        if (attachment) {
          const filename = attachment.querySelector('.title')?.textContent.trim();
          if (!filename || !/\.(pdf|xlsx?)$/i.test(filename)) return null;
          return { key: filename, done: el.dataset.dcMaxDone };
        }
        let box = el, filename;
        while (box && box.innerText.length < 1000) {
          filename = box.innerText.split('\n').map(x => x.trim()).find(x => /\.(pdf|xlsx?)$/i.test(x));
          if (filename) break;
          if (box.querySelectorAll('button, [role=button]').length > 4) break;
          box = box.parentElement;
        }
        if (!filename) return null;
        return { key: filename, done: el.dataset.dcMaxDone };
      });
      if (!info || (options.only && !options.only.has(info.key))) continue;
      const ids = await button.evaluate(attachmentIds);
      const mark = sha256(JSON.stringify([ids, info.key]));
      const id = Object.values(ids).every(Boolean) && JSON.stringify(ids);
      if (info.done === mark || (id && stable.has(id))) continue;
      let download;
      try {
        download = await takeDownload(page, button, info.key, ids);
      } catch {
        unsafeDownloads.add(page);
        await failure(info.key, restartRequired);
        throw Error(restartRequired);
      }
      try { if (await save(download, info.key, {group, ...ids})) saved++; }
      catch (error) {
        await failure(info.key, error.message);
        console.log('Проверьте файл «' + info.key + '»: ' + error.message);
        failed++;
      }
      finally { await download.delete().catch(() => {}); }
      found++;
      if (id) stable.add(id);
      await button.evaluate((el,key) => { el.dataset.dcMaxDone = key; }, mark).catch(() => {});
    }
    await Promise.all(handles.map(handle => handle.dispose()));
    if (reached) {
      options.ending = 'checkpoint';
      return { found, saved, failed };
    }
    const before = await pane.evaluate(el => {
      const old = [el.scrollTop, el.scrollHeight, el.innerText.slice(0, 256)];
      el.scrollBy(0, -Math.max(64, el.clientHeight * .65));
      return JSON.stringify(old);
    });
    await page.waitForTimeout(900);
    const after = await pane.evaluate(el => JSON.stringify([el.scrollTop, el.scrollHeight, el.innerText.slice(0, 256)]));
    idle = before === after ? idle + 1 : 0;
    if (idle >= 4) {
      const atTop = await pane.evaluate(el => el.scrollTop <= 2 && !el.querySelector('[aria-busy="true"]'));
      if (!atTop) throw Error('MAX прекратил прокрутку до начала доступной истории. Повторите обход.');
      options.ending = 'top';
      return { found, saved, failed };
    }
  }
}

// Отдельный повтор не обходит сообщения, не скачивает вложения и не двигает границу истории.
export async function pendingInventories(store) {
  const pending = [];
  for (const group of groups) {
    const audit = await readJson(path.join(store.root,'.intake','max-audit-'+sha256(group).slice(0,12)+'.json'));
    if (audit?.group === group && audit.readable === false) pending.push(group);
  }
  return pending;
}
// MAX сначала рисует «Все», папки и нужная группа появляются позже.
export async function openInvoiceGroup(page, group) {
  if (!groups.includes(group)) throw Error('Неизвестная группа счетов.');
  const chats = page.getByText(group, { exact: true }).filter({ visible: true });
  const folder = page.getByText('работ', { exact: true }).filter({ visible: true }).first();
  const chat = chats.first();
  await chat.or(folder).first().waitFor({ timeout: 300000 });
  if (!await chat.isVisible()) await folder.click({ timeout: 15000 });
  await chat.click({ timeout: 30000 });
  await chats.nth(1).waitFor({ timeout: 20000 });
}

export function maxMode(args) {
  if (args.some(flag=>!['--files-only','--instances-only','--retry','--retry-only','--full'].includes(flag)))
    throw Error('Неизвестный режим MAX. Загрузка не начата.');
  const retryOnly = args.includes('--retry-only') || args.includes('--retry');
  const full = args.includes('--full');
  if (full && retryOnly) throw Error('Запускайте полный обход и повтор отдельно.');
  const filesOnly = args.includes('--files-only');
  const instancesOnly = args.includes('--instances-only');
  if ((filesOnly || instancesOnly) && args.length !== 1) throw Error('Запускайте сверку списка отдельно.');
  return { retryOnly, full, filesOnly, instancesOnly };
}

async function main() {
  const { retryOnly, full, filesOnly, instancesOnly } = maxMode(process.argv.slice(2));
  const { chromium } = await import('../design-checks/node_modules/playwright-core/index.mjs');
  const stateDir = fileURLToPath(new URL('../../pult/.state/', import.meta.url));
  const settings = await readJson(path.join(stateDir, 'document-intake.json'));
  const data = path.join(process.env.LOCALAPPDATA || homedir(), 'DataCore');
  const store = await openRoot(settings?.root || path.join(data, 'Разбор документов'), { localized: true });
  const targets = filesOnly ? await pendingInventories(store) : groups;
  if (!targets.length) { console.log('Нет отчётов с непрочитанным списком файлов.'); return; }
  const browser = await chromium.launchPersistentContext(path.join(data,'MAX-счета'), { channel: 'msedge', chromiumSandbox: true, headless: false, acceptDownloads: !filesOnly, viewport: null });
  try {
    if (instancesOnly) {
      let failed = false;
      const openGroup = async group => {
        const tab = await browser.newPage();
        try {
          await tab.goto('https://web.max.ru/');
          await openInvoiceGroup(tab, group);
          return tab;
        } catch (error) { await tab.close().catch(()=>{}); throw error; }
      };
      for (const group of groups) {
        try {
          const {audit,attempted,remaining} = await checkSelectedInstances({store,group,openGroup});
          console.log(group + ' — обработано ' + attempted + ', в спорных группах имён осталось ' + remaining +
            ', сверено ' + audit.verifiedCount + ' из ' + audit.remoteCount + '. ' + audit.status + '.');
          failed ||= remaining > 0;
        } catch (error) {
          failed = true;
          console.error(group + ' — ' + error.message.split('\n')[0]);
        }
      }
      if (failed) throw Error('Остались спорные вложения или непрочитанный список. Проверьте отчёты MAX.');
      return;
    }
    const page = browser.pages()[0] || await browser.newPage();
    await page.goto('https://web.max.ru/');
    console.log('При первом запуске войдите в MAX в открытом окне. Оставьте видимым список с обеими группами счетов.');
    let incomplete = false;
    async function sync(group) {
      if (group !== groups[0]) await page.goto('https://web.max.ru/');
      await openInvoiceGroup(page, group);
      if (filesOnly) {
        const audit = await auditMaxFiles({page,group,store});
        console.log(group + (audit.readable ? ' — файлов ' + audit.remoteCount + ', сверено ' + audit.verifiedCount : ' — список «Файлы» не прочитан') +
          ', в очереди ' + audit.retry.length + '. ' + audit.status + '.');
        incomplete ||= !audit.readable || audit.status !== 'сверено по списку';
        return;
      }
      const journal = path.join(store.root, '.intake', 'max-' + sha256(group).slice(0,12) + '.json');
      const journalState = await readJson(journal) || {};
      const startedAt = new Date().toISOString();
      const retry = new Map(journalState.issues || []);
      const checkpoint = () => jsonAtomic(journal, {...journalState, group, issues:[...retry]});
      if (retryOnly) {
        const historyUrl = page.url();
        const initial = await auditMaxFiles({page,group,store});
        queueMissing(initial,retry);
        await checkpoint();
        console.log(group + ': перед повтором во вкладке «Файлы» ' + (initial.remoteCount ?? 'список не прочитан') + ', в очереди ' + retry.size + '.');
        await page.goto(historyUrl);
        await page.getByText(group,{exact:true}).last().waitFor();
      }
      const options = {
        messages: await messageLog(path.join(store.root,'.intake','max-messages-' + sha256(group).slice(0,12) + '.jsonl'),group),
        previous: retryOnly || full || retry.size || journalState.chatUrl !== page.url() ? null : journalState.head,
        only: retryOnly ? new Set(retry.keys()) : null,
      };
      const notes = new Map(), hashes = await namedSources(store, group), changed = new Set();
      const failedThisRun = new Set();
      function observe(rows) {
        for (const {name, kind, text} of rows) {
          const set = notes.get(name) || new Map();
          const key = JSON.stringify([kind,text]);
          if (!set.has(key)) changed.add(name);
          set.set(key, {group,kind,text});
          notes.set(name,set);
        }
      }
      async function flush() {
        for (const name of changed) {
          const files = hashes.get(name) || [];
          for (const hash of files) {
            const file = path.join(store.root,'.max-invoices', hash + '.json');
            const receipt = await readJson(file);
            if (!receipt) continue;
            const merged = new Map();
            function addNote(note) {
              const safe = files.size > 1 && note.group === group ? {...note,kind:'nearby'} : note;
              merged.set(JSON.stringify(safe),safe);
            }
            for (const note of receipt.notes || []) addNote(note);
            for (const note of notes.get(name)?.values() || []) {
              addNote(note);
            }
            const sources = {...receipt.sources, [group]:[...new Set([...(receipt.sources?.[group] || []),name])]};
            await jsonAtomic(file,{...receipt,sources,groups:[...new Set([...(receipt.groups || []),group])],notes:[...merged.values()]});
          }
        }
        changed.clear();
      }
      try {
        const summary = await scanGroup(page, group, async (download, name, origin) => {
          const saved = await keepDownload(store, download, hash => {
            const files = hashes.get(name) || new Set();
            files.add(hash);
            hashes.set(name, files);
            changed.add(name);
          }, origin);
          if (!failedThisRun.has(name) && retry.delete(name)) await checkpoint();
          return saved;
        }, async rows => { observe(rows); await flush(); }, async (name, reason) => {
          failedThisRun.add(name);
          retry.set(name, reason);
          await checkpoint();
        }, options);
        await flush();
        const chatUrl = page.url();
        await checkpoint();
        const audit = await auditMaxFiles({page,group,store});
        queueMissing(audit,retry);
        const verified = audit.status === 'сверено по списку';
        console.log(group + ': во вкладке «Файлы» ' + (audit.remoteCount ?? 'список не прочитан') + ', сверено ' + audit.verifiedCount + '.');
        journalState.lastRun = {startedAt, at:new Date().toISOString(), ending:options.ending, retryOnly, ...summary};
        if (verified && !retry.size && options.head && (options.ending === 'top' || options.ending === 'checkpoint')) {
          journalState.head = options.head || null;
          journalState.chatUrl = chatUrl;
          journalState.coveredThrough = startedAt;
        }
        await checkpoint();
        console.log(group + ': проверено ' + summary.found + ', новых ' + summary.saved + ', требуют повтора ' + summary.failed + '.');
        incomplete ||= !verified || retry.size > 0;
      } finally {
        await flush();
      }
    }
    for (const group of targets) {
      try {
        await sync(group);
      } catch (error) {
        incomplete = true;
        if (filesOnly) { console.log(group + ' — список не проверен.'); continue; }
        const journal = path.join(store.root, '.intake', 'max-' + sha256(group).slice(0,12) + '.json');
        const previous = await readJson(journal) || {};
        await jsonAtomic(journal, {...previous, group, interruptedAt:new Date().toISOString()});
        console.log(group + ': обход прерван. ' + error.message);
        if (page.isClosed() || unsafeDownloads.has(page)) break;
      }
    }
    if (filesOnly) {
      if (incomplete) throw Error('Сверка не завершена. Очередь и история не изменены.');
      return;
    }
    const register = fileURLToPath(new URL('./max-register.py', import.meta.url));
    const { stdout } = await promisify(execFile)('python', [register, '--root', store.root], { windowsHide:true });
    const totals = JSON.parse(stdout);
    console.log('Реестр счетов: файлов ' + totals.files + ', с подтверждёнными номером, датой и суммой ' + totals.confirmed + '.');
    const report = await auditMaxMessages({root:store.root, modelBase:settings?.modelBase, model:settings?.model});
    console.log('Сверка переписки: ' + report.checked + ' из ' + report.total + ', к просмотру ' + report.reviewCount + '.');
    if (incomplete || report.status !== 'reviewed_snapshot') throw Error('Есть расхождения или незавершённые проверки. См. отчёты сверки в папке разбора.');
  } finally { await browser.close(); }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error('Загрузка MAX остановлена. ' + error.message); process.exitCode = 1; });
}

