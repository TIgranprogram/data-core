import fs from 'node:fs/promises';
import path from 'node:path';
import { arrivalsOf, exists, inboxFiles, jsonAtomic, lock, MAX_BYTES, readJson, readOriginal, sha256, uid } from './store.mjs';

const supported = /\.(?:pdf|xlsx?)$/iu;
const normal = s => s.normalize('NFC').trim().replace(/\s+/gu, ' ').replace(/\s+(?=\.(?:pdf|xlsx?)$)/iu, '').toLowerCase();
const allowed = ['СПОРТСТРОЙЮГ счета 2026', 'СПОРТИН-ЮГ счета 2026'];

async function readPanel(page, group, inspect) {
  const title = page.getByText(group, { exact: true }).last();
  await title.click({timeout:8000});
  const tab = page.getByText('Файлы', {exact:true}).last();
  await tab.click({timeout:8000});
  await page.waitForTimeout(500);
  const panel = await tab.evaluateHandle(el => {
    const parentScroller = el.closest('.scrollable');
    if (parentScroller && !parentScroller.querySelector('.bubbleContent')) return parentScroller;
    const aria = document.getElementById(el.closest('[aria-controls]')?.getAttribute('aria-controls') || '');
    if (aria && !aria.querySelector('.bubbleContent')) return aria;
    const visible = n => n.clientWidth && n.clientHeight;
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (n.querySelector('.bubbleContent')) break;
      const boxes = [n, ...n.querySelectorAll('*')].filter(x => visible(x) && x.clientHeight > 120 &&
        ['auto','scroll'].includes(getComputedStyle(x).overflowY));
      if (boxes.length) return boxes.sort((a,b)=>b.clientHeight-a.clientHeight)[0];
    }
    return null;
  });
  const pane = panel.asElement();
  if (!pane) throw Error('Не удалось подтвердить границы списка «Файлы».');
  const scroller = await pane.evaluateHandle(el => [el,...el.querySelectorAll('*')].find(x =>
    x.clientHeight > 100 && x.scrollHeight > x.clientHeight + 1 && ['scroll','auto'].includes(getComputedStyle(x).overflowY)) || el);
  const scroll = scroller.asElement();
  await scroll.evaluate(el => el.scrollTo(0,0));
  const documents = new Map();
  let end = 0;
  try {
    for (let i=0; i<20000; i++) {
      const state = await scroll.evaluate(el => {
        if (!el.isConnected || el.querySelector('.bubbleContent')) throw Error('Панель файлов закрылась.');
        const rows = [];
        const origin = el.getBoundingClientRect().top;
        const cards = [...el.querySelectorAll('button:has(.title):has(.info)')];
        for (const [index, card] of cards.entries()) {
          const name = card.querySelector('.title').textContent.trim();
          const info = card.querySelector('.info').textContent.trim();
          const ext = /^(PDF|XLSX?)(?=\s|[•·,]|$)/iu.exec(info);
          if (!ext || !name) continue;
          const y = card.getBoundingClientRect().top - origin;
          if (y < -10 || y > el.clientHeight + 10) continue;
          card.dataset.dcAuditIndex = String(index);
          rows.push({index,name:name + '.' + ext[1].toLowerCase(), key: card.closest('[data-message-id]')?.getAttribute('data-message-id') || String(Math.round(y + el.scrollTop))});
        }
        for (const node of cards.length ? [] : el.querySelectorAll('*')) {
          if (!node.getClientRects().length || node.childElementCount || !node.textContent.trim()) continue;
          const name = [node.getAttribute('title'),node.textContent].find(t=>t && /\.(pdf|xlsx?)$/iu.test(t.trim()));
          if (!name) continue;
          const y = node.getBoundingClientRect().top - origin;
          if (y < -10 || y > el.clientHeight + 10) continue;
          const file = node.closest('[data-message-id]');
          rows.push({ name:name.trim(), key: file?.getAttribute('data-message-id') || String(Math.round(y + el.scrollTop)) });
        }
        return {rows, top:el.scrollTop, height:el.scrollHeight, viewport:el.clientHeight,
          empty:/нет файлов|файлов пока нет|файлов нет/iu.test(el.innerText)};
      });
      for (const row of state.rows) {
        const key = row.key + '/' + row.name;
        if (documents.has(key)) continue;
        documents.set(key, row.name);
        if (inspect && Number.isInteger(row.index)) await inspect(row,scroll);
      }
      if (state.top + state.viewport >= state.height - 2) end++; else end=0;
      if (end >= (documents.size || state.empty ? 4 : 12)) return { names:[...documents.values()], readable:documents.size > 0 || state.empty };
      await scroll.evaluate(el=>el.scrollBy(0,Math.max(1,el.clientHeight * 0.75)));
      await page.waitForTimeout(end ? 600 : 180);
    }
    throw Error('Список файлов не достиг конца за время проверки.');
  } finally { await scroller.dispose(); await panel.dispose(); }
}

async function localFiles(store, group) {
  const folder = path.join(store.root, '.max-invoices');
  const receipts = (await exists(folder)) ? await fs.readdir(folder) : [];
  const inbox = await inboxFiles(store), entries = await arrivalsOf(store);
  const verified = new Map();
  for (const file of receipts) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
    const row = await readJson(path.join(folder,file));
    if (!row || typeof row.name !== 'string' || !supported.test(row.name)) continue;
    const owned = row.groups?.includes(group) || row.notes?.some(n=>n.group === group);
    const hash = file.slice(0,-5);
    const prefix = 'MAX-' + hash.slice(0,16) + '-';
    let intact = false;
    if (owned) {
      for (const candidate of inbox.filter(x=>x.startsWith(prefix))) {
        const source = path.join(store.folders.inbox,candidate);
        const stat = await exists(source);
        if (stat?.isFile() && stat.size <= MAX_BYTES && sha256(await fs.readFile(source)) === hash) { intact = true; break; }
      }
      if (!intact) for (const entry of entries.filter(e=>e.hash === hash || e.name.startsWith(prefix))) {
        try { intact = sha256(await readOriginal(store, entry)) === hash; } catch { continue; }
        if (intact) break;
      }
    }
    const key = normal(row.name), matches = verified.get(key) || [];
    matches.push({hash, owned:!!owned, intact});
    verified.set(key,matches);
  }
  return verified;
}

export function reconcileMaxFiles(names, verified, retry, readable) {
  const counts = new Map();
  for (const name of names) {
    const key = normal(name), entry = counts.get(key) || {name, count:0};
    entry.count++;
    counts.set(key,entry);
  }
  const rows = [];
  for (const [key,{name,count}] of counts) {
    const matches = verified.get(key) || [], scoped = matches.filter(x=>x.owned);
    let state;
    if (!matches.length) state = 'отсутствует локальная квитанция';
    else if (!scoped.length) state = 'группа не подтверждена';
    else if (scoped.length > 1 || count > 1) state = 'совпадение имён — проверить документы';
    else if (!scoped[0].intact) state = 'оригинал отсутствует или изменился';
    else state = 'сверено';
    rows.push({name,count,state,hashes:scoped.map(x=>x.hash)});
  }
  if (readable) for (const [key,matches] of verified) {
    const scoped = matches.filter(m=>m.owned);
    if (scoped.length && !counts.has(key)) rows.push({name:key,count:0,state:'локальный файл не найден в просмотренной части MAX',hashes:scoped.map(m=>m.hash)});
  }
  const verifiedCount = rows.filter(r=>r.state === 'сверено').length;
  return {status:readable && verifiedCount === names.length && rows.length === verifiedCount && retry.length === 0 ? 'сверено по списку' : 'требуется сверка',
    remoteCount:readable ? names.length : null, verifiedCount, rows, retry};
}

export async function auditMaxFiles({page,group,store}) {
  if (!allowed.includes(group)) throw Error('Проверка доступна только для выбранных групп счетов.');
  let inventory = {names:[],readable:false};
  try { inventory = await readPanel(page,group); } catch { /* Отразим неполный обход в отчёте. */ }
  return writeReport(store,group,inventory,new Date().toISOString());
}

export async function refreshMaxFiles({store,group}) {
  if (!allowed.includes(group)) throw Error('Неизвестная группа.');
  const id = sha256(group).slice(0,12);
  const saved = await readJson(path.join(store.root,'.intake','max-audit-'+id+'.json'));
  if (!saved || saved.group !== group || !Array.isArray(saved.rows)) throw Error('Нет сводки вкладки «Файлы».');
  const names = saved.rows.flatMap(row=> Array.from({length:row.count},()=>row.name));
  const readable = saved.readable ?? (names.length > 0 && !saved.limitations?.some(note=>note.includes('Полнота просмотра списка не подтверждена')));
  return writeReport(store,group,{names,readable},saved.listedAt || saved.checkedAt);
}

async function writeReport(store,group,inventory,listedAt) {
  if (!allowed.includes(group)) throw Error('Проверка доступна только для выбранных групп счетов.');
  const limitations = ['Сверка охватывает PDF, XLS и XLSX, видимые во вкладке «Файлы». Совпадение имени проверяется в пределах группы; целостность локального файла — по SHA-256.'];
  if (!inventory.readable) limitations.push('Полнота просмотра списка не подтверждена. Повторите только сверку вкладки «Файлы» после завершения загрузки MAX.');
  const id = sha256(group).slice(0,12);
  const retry = (await readJson(path.join(store.root,'.intake','max-' + id + '.json')))?.issues || [];
  const locals=await localFiles(store,group);
  const result = reconcileMaxFiles(inventory.names, locals, retry, inventory.readable);
  const individual=await readJson(path.join(store.root,'.intake','max-instances-'+id+'.json'));
  if (individual?.complete && individual.group===group && individual.listedAt===listedAt) {
    const intact=new Set([...locals.values()].flat().filter(m=>m.owned && m.intact).map(m=>m.hash));
    const byName=new Map();
    for(const item of individual.records || []) {
      const key=normal(item.name);
      if (!byName.has(key)) byName.set(key,[]);
      byName.get(key).push(item);
    }
    for(const row of result.rows) {
      const items=byName.get(normal(row.name));
      if (!items || items.length!==row.count || !items.every(r=>r.verified && intact.has(r.hash))) continue;
      row.state='сверено по отдельным скачиваниям';
      row.hashes=[...new Set(items.map(r=>r.hash))];
    }
    result.verifiedCount=result.rows.reduce((n,r)=>n+(['сверено','сверено по отдельным скачиваниям'].includes(r.state)?r.count:0),0);
    if(inventory.readable && result.verifiedCount===result.remoteCount)
      if (!retry.length && result.rows.every(r=>r.count)) result.status='сверено по списку';
      else limitations.push('Все карточки вкладки сверены. Дополнительные записи из истории сообщений показаны отдельно.');
  }
  result.group = group;
  result.readable = inventory.readable;
  result.listedAt = listedAt;
  result.checkedAt = new Date().toISOString();
  result.limitations = limitations;
  result.reportPath = path.join(store.root, 'Сверка файлов MAX — ' + group + '.txt');
  const text = [group, result.status, (result.readable ? 'Список MAX получен ' : 'Список MAX не прочитан, попытка ') + listedAt, 'Локальные файлы проверены ' + result.checkedAt,
    'В списке MAX: ' + (result.remoteCount ?? 'количество неизвестно') + '. Сверено с оригиналом: ' + result.verifiedCount + '. В очереди повтора: ' + retry.length + '.',
    ...limitations, '', ...result.rows.map(r=>r.state+' · '+r.name+' ('+r.count+')'), '', ...retry.map(([name,reason])=>'Повтор · '+name+' · '+reason)].join('\r\n');
  const temp = path.join(store.root,'.intake',uid()+'.tmp');
  await fs.writeFile(temp, '\uFEFF'+text,'utf8');
  await fs.rename(temp,result.reportPath);
  const current = path.join(store.root,'.intake','max-audit-'+id+'.json');
  if (!result.readable) {
    const prior = await readJson(current);
    if (prior?.readable && prior.group === group) await jsonAtomic(path.join(store.root,'.intake','max-previous-'+id+'.json'),prior);
  }
  await jsonAtomic(current,result);
  return result;
}

async function logAttempt(store,group,listedAt,record) {
  const file=path.join(store.root,'.intake','max-attempts-'+sha256(group).slice(0,12)+'.jsonl');
  await fs.appendFile(file,JSON.stringify({at:new Date().toISOString(),listedAt,name:record.name,
    slot:record.slot,hash:record.hash,issue:record.issue,added:record.added})+'\n',{mode:0o600});
}

async function saveInstance(store,group,record,item) {
  record.remoteName = path.win32.basename(item.suggestedFilename());
  const source = await item.path();
  if (!source || (await fs.stat(source)).size > MAX_BYTES) { record.issue='Файл недоступен или превышает лимит разбора.'; return; }
  const hash = sha256(await fs.readFile(source));
  record.hash = hash;
  const { keepDownload } = await import('./max-invoices.mjs');
  record.added = await keepDownload(store,item);
  const file = path.join(store.root,'.max-invoices',hash+'.json');
  const release=await lock(store.root);
  try {
    const receipt = await readJson(file);
    if (receipt) {
      const names = new Set(receipt.sources?.[group] || []);
      names.add(record.name);
      const sources = {...receipt.sources,[group]:[...names]};
      await jsonAtomic(file, {...receipt,groups:[...new Set([...(receipt.groups || []),group])],sources});
    }
  } finally { await release(); }

}

// Положение карточки идентифицирует её только внутри текущего прохода, без повторного применения к другому срезу MAX.
function needsInstance(row) {
  return row.count > 0 && ['отсутствует локальная квитанция','совпадение имён — проверить документы'].includes(row.state);
}

function sameList(rows,names) {
  const counts = new Map();
  for (const name of names) counts.set(normal(name),(counts.get(normal(name)) || 0)+1);
  return rows.every(row=>(counts.get(normal(row.name)) || 0)===row.count)
    && rows.reduce((n,r)=>n+r.count,0)===names.length;
}

export async function auditMaxInstances({page,group,store,selectedOnly=false}) {
  if (!allowed.includes(group)) throw Error('Неизвестная группа.');
  const id = sha256(group).slice(0,12);
  const audit = await readJson(path.join(store.root,'.intake','max-audit-'+id+'.json'));
  if (!audit?.readable || audit.group !== group) throw Error('Сначала нужна полная сверка вкладки.');
  const disputed = new Set(audit.rows.filter(r=>selectedOnly ? needsInstance(r) : r.count && r.state !== 'сверено').map(r=>normal(r.name)));
  const records = [], inflightNames = new Set();
  const filenameKey = name => normal(path.win32.basename(name)).replace(/ \(\d+\)(?=\.(pdf|xlsx?)$)/u,'');
  const inventory = await readPanel(page,group,async (row,scroll)=>{
    if (!disputed.has(normal(row.name))) return;
    const record = {name:row.name,slot:row.key};
    records.push(record);
    const nameKey = filenameKey(row.name);
    const card = await scroll.$('button[data-dc-audit-index="'+row.index+'"]');
    if (!card) {
      record.issue='Карточка изменилась при чтении.';
      if (selectedOnly) await logAttempt(store,group,audit.listedAt,record);
      return;
    }
    let item;
    try {
      const data = await card.evaluate(el=>({title:el.querySelector('.title')?.textContent.trim(),
        info:el.querySelector('.info')?.textContent.trim(), label:el.getAttribute('aria-label'), disabled:el.disabled}));
      record.sizeLabel=data.info;
      if (data.disabled || /недоступ/i.test([data.info,data.label].join(' '))) { record.issue='MAX пометил вложение недоступным.'; return; }
      if (inflightNames.has(nameKey)) { record.issue='Требуется повтор в новой вкладке после тайм-аута одноимённого файла.'; return; }
      if (!data.title || !data.info || normal(data.title + '.' + data.info.split(/\s/u)[0]) !== normal(row.name)) {
        record.issue='Название карточки изменилось.'; return;
      }
      const emit = page.waitForEvent('download',{timeout:12000,predicate:d=>filenameKey(d.suggestedFilename())===nameKey});
      try { [item]=await Promise.all([emit, card.evaluate(el=>el.click())]); }
      catch { inflightNames.add(nameKey); record.issue='MAX не передал вложение с подтверждённым именем.'; return; }
      await saveInstance(store,group,record,item);
    } catch { record.issue='Не удалось проверить или сохранить полученные байты.'; }
    finally {
      await item?.delete().catch(()=>{});
      await card.dispose();
      if (selectedOnly) await logAttempt(store,group,audit.listedAt,record);
    }
  });
  const locals = await localFiles(store,group);
  const intact = new Set([...locals.values()].flat().filter(x=>x.intact).map(x=>x.hash));
  for (const row of records) {
    if (row.hash && !intact.has(row.hash)) row.issue ||= 'Не найден локальный оригинал с тем же SHA-256.';
    row.verified = !!row.hash && !row.issue;
  }
  const expected = audit.rows.reduce((n,row)=>n+(disputed.has(normal(row.name))?row.count:0),0);
  const counts = new Map();
  for (const r of records) counts.set(normal(r.name),(counts.get(normal(r.name))||0)+1);
  const sameInventory = audit.rows.every(r=>(counts.get(normal(r.name)) || 0) === (disputed.has(normal(r.name)) ? r.count : 0));
  const result = {group,checkedAt:new Date().toISOString(),listedAt:audit.listedAt,expected,scanned:records.length,
    verified:records.filter(r=>r.verified).length, added:records.filter(r=>r.added).length, complete:inventory.readable && sameInventory && sameList(audit.rows,inventory.names),records};
  return saveInstancesReport(store,result);
}

async function saveInstancesReport(store,result) {
  const {group,expected,records}=result;
  const id=sha256(group).slice(0,12);
  const latest=path.join(store.root,'.intake','max-instances-'+id+'.json');
  const previous=await readJson(latest);
  if (previous) await jsonAtomic(path.join(store.root,'.intake','max-instances-'+id+'-'+uid()+'.json'),previous);
  await jsonAtomic(latest,result);
  const output = path.join(store.root,'Сверка повторных вложений MAX — '+group+'.txt');
  const text = [group, 'Проверка отдельных вложений по SHA-256 · '+result.checkedAt,
    'Карточек в перечне: '+expected+'; просмотрено: '+result.scanned+'; SHA-256 совпал: '+result.verified+'; новых оригиналов: '+result.added+'.',
    ...(result.complete?[]:['Состав списка изменился или обход не завершён.']), '',
    'Требуют сверки', ...records.filter(r=>!r.verified).map(r=>r.name+' · '+r.issue+' · позиция '+r.slot), '',
    'Проверенные появления', ...records.filter(r=>r.verified).map(r=>r.name+' · позиция '+r.slot+' · '+r.hash)].join('\r\n');
  const tmp=path.join(store.root,'.intake',uid()+'.tmp');
  await fs.writeFile(tmp,'\uFEFF'+text,'utf8');
  await fs.rename(tmp,output);
  return {...result,output};
}

// Проводим ровно один проход. На следующем запуске повторяем лишь неудачные карточки.
export async function checkSelectedInstances({store,group,openGroup}) {
  if (!allowed.includes(group)) throw Error('Неизвестная группа.');
  const id=sha256(group).slice(0,12);
  const audit=await refreshMaxFiles({store,group});
  if (!audit.readable || !audit.listedAt) throw Error('Сначала нужна читаемая сверка вкладки «Файлы».');
  const selected=audit.rows.filter(needsInstance);
  if (!selected.length) return {audit,attempted:0,remaining:0};
  const previous=await readJson(path.join(store.root,'.intake','max-instances-'+id+'.json'));
  const ready=previous?.group===group && previous.listedAt===audit.listedAt && previous.complete;
  const page=await openGroup(group);
  let result,attempted;
  try {
    if (ready) {
      const inventory=await readPanel(page,group);
      if (!inventory.readable || !sameList(audit.rows,inventory.names)) throw Error('Список изменился. Нужна новая сверка файлов MAX.');
      const wanted=new Set(selected.map(r=>normal(r.name)));
      const pending=previous.records.filter(r=>wanted.has(normal(r.name)));
      if (selected.some(r=>pending.filter(p=>normal(p.name)===normal(r.name)).length!==r.count))
        throw Error('Нет однозначной связи с прежними карточками. Нужна новая сверка файлов MAX.');
      attempted=pending.filter(r=>!r.verified).length;
    } else {
      result=await auditMaxInstances({store,group,page,selectedOnly:true});
      attempted=result.scanned;
    }
  } finally { await page.close(); }
  if (ready) result=await retryMaxInstances({store,group,openGroup,workers:1,selectedOnly:true});
  if (!result.complete) throw Error('Состав списка изменился. Поштучный отчёт сохранён, требуется новая сверка.');
  const updated=await refreshMaxFiles({store,group});
  const remaining=updated.rows.filter(needsInstance).reduce((n,r)=>n+r.count,0);
  return {audit:updated,attempted,remaining};
}

// Повтор использует отдельную вкладку для одной карточки. Любое полученное событие загрузки
// в этой вкладке относится к единственному клику, даже если имя из MAX изменилось.
export async function retryMaxInstances({store,group,openGroup,workers=2,selectedOnly=false}) {
  if (!allowed.includes(group)) throw Error('Неизвестная группа.');
  const id=sha256(group).slice(0,12);
  const result=await readJson(path.join(store.root,'.intake','max-instances-'+id+'.json'));
  if (!result?.complete || result.group!==group) throw Error('Нет полного списка отдельных вложений.');
  const audit=await readJson(path.join(store.root,'.intake','max-audit-'+id+'.json'));
  if (!audit?.readable || audit.group!==group || audit.listedAt!==result.listedAt) throw Error('Перечень относится к другому срезу MAX.');
  const wanted=new Set(audit.rows.filter(needsInstance).map(r=>normal(r.name)));
  const queue=result.records.filter(r=>!r.verified && (!selectedOnly || wanted.has(normal(r.name)))), found=Symbol();
  async function run() {
    for (;;) {
      const r=queue.shift();
      if (!r) return;
      let page;
      try {
        page=await openGroup(group);
        await readPanel(page,group,async (row,scroll)=>{
          if (row.key!==r.slot || row.name!==r.name) return;
          const card=await scroll.$('button[data-dc-audit-index="'+row.index+'"]');
          if (!card) return;
          let item;
          try {
            const data=await card.evaluate(el=>({title:el.querySelector('.title')?.textContent.trim(),
              info:el.querySelector('.info')?.textContent.trim(),disabled:el.disabled,label:el.getAttribute('aria-label')}));
            if (!data.info || data.info!==r.sizeLabel || !data.title || normal(data.title+'.'+data.info.split(/\s/u)[0])!==normal(r.name)) return;
            if (data.disabled || /недоступ/iu.test([data.info,data.label].join(' '))) {
              r.issue='MAX пометил вложение недоступным.';
              throw found;
            }
            const [download]=await Promise.all([page.waitForEvent('download',{timeout:18000}),card.evaluate(el=>el.click())]);
            item=download;
            delete r.issue;
            await saveInstance(store,group,r,item);
          } catch (error) {
            if (error===found) throw error;
            const status=await card.evaluate(el=>[el.innerText,el.getAttribute('aria-label'),document.querySelector('[role=alert]')?.innerText].join(' ')).catch(()=>'');
            r.issue=/недоступ|ист[её]к/iu.test(status)?'MAX сообщает, что файл недоступен.':'При отдельном запросе MAX не передал содержимое файла.';
          } finally { await item?.delete().catch(()=>{}); await card.dispose(); }
          throw found;
        });
        r.issue='Карточка из предыдущего перечня не опознана при повторе.';
      } catch(e) { if(e!==found) r.issue='Повторный просмотр списка прерван.'; }
      finally {
        await page?.close().catch(()=>{});
        if (selectedOnly) await logAttempt(store,group,audit.listedAt,r);
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(Math.max(1,workers),3)},run));
  const locals=await localFiles(store,group);
  const intact=new Set([...locals.values()].flat().filter(x=>x.intact).map(x=>x.hash));
  for(const r of result.records) {
    if(r.hash && !intact.has(r.hash)) r.issue ||= 'Не найден локальный оригинал с тем же SHA-256.';
    r.verified=!!r.hash && !r.issue;
  }
  result.checkedAt=new Date().toISOString();
  result.verified=result.records.filter(r=>r.verified).length;
  result.added=result.records.filter(r=>r.added).length;
  return saveInstancesReport(store,result);
}
