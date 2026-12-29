// C377. Только личный вход Пульта. Файл и все реквизиты читаются заново при подтверждении.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import { connectApi } from './api.mjs';
import { Review } from './max-order-xlsx.mjs';
import { IntakeError, jsonAtomic, readJson, sha256, lock } from './store.mjs';

const fail = message => new IntakeError('MAX_CONTRACT', message);
const stale = () => fail('Состав договора или состояние на сайте изменились. Повторите сверку.');
const id = row => row?.id || row?._id;
const oid = value => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const clean = v => String(v ?? '').trim().replace(/\s+/g,' ').toUpperCase().replaceAll('Ё','Е');
const number = v => clean(v).replace(/^№\s*/, '').replace(/\s*[\[(]2026[\])]$/,'').replace(/^0+(?=\d)/,'');
const key = doc => doc.company + '|' + number(doc.orderNo);
const uid = hash => 'max-xlsx-' + hash;
const textFields = ['title', 'unit', 'kind', 'color', 'notes'];
const photos = line => line.photos || [];
const photoCount = doc => doc.lines.reduce((n, line) => n + photos(line).length, 0);

async function registry(api) {
  const result = [];
  for (const deleted of [0, 1]) {
    const seen = new Set();
    for (let page = 1; ; page++) {
      const data = await api.get('/salesorders', { filter:'all', deleted, page, limit:200, sort:'createdAt' });
      if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total) || data.page !== page || page > 500) throw stale();
      for (const row of data.items) {
        if (!oid(id(row)) || seen.has(id(row))) throw stale();
        seen.add(id(row));
        result.push({ ...row, trash: Boolean(deleted) });
      }
      if (seen.size === data.total) break;
      if (!data.items.length || seen.size > data.total) throw stale();
    }
  }
  return result;
}

function validate(doc) {
  const valid = (value, limit) => typeof value === 'string' && clean(value) && value.length <= limit;
  if (!['СИЮ','ССЮ','СПОРТСЕТ'].includes(doc.company) || !valid(doc.orderNo,50) || !valid(doc.customer,300)
    || !doc.lines?.length || doc.notes?.length > 5000 || doc.paymentForm?.length > 50
    || doc.lines.some(l => !valid(l.title,500) || !valid(l.unit,30) || !(Number.isFinite(l.qty) && l.qty > 0)
      || l.kind?.length > 100 || l.color?.length > 100 || l.notes?.length > 2000
      || photos(l).some(p => !Buffer.isBuffer(p.bytes) || !p.bytes.length || !['image/jpeg','image/png','image/webp','image/gif'].includes(p.mime)))) {
    throw fail('Сверьте реквизиты, количество, единицы и изображения Excel.');
  }
}

// У одного номера могут быть разные фирмы. Файл с другой редакцией не дописываем в старый договор.
function classify(doc, hash, rows, journal) {
  const candidates = rows.filter(r => r.clientUid === uid(hash) || (number(r.orderNo) === number(doc.orderNo)
    && (!r.companyName || clean(r.companyName) === doc.company || clean(r.customer) === clean(doc.customer))));
  if (candidates.length > 1) return 'Несколько совпадений, нужна сверка';
  const [row] = candidates;
  if (!row) return journal?.contractId ? 'Прежний договор не найден, нужна сверка' : '';
  if (row.trash) return 'Похожий договор в корзине';
  if (row.clientUid !== uid(hash)) return 'Номер уже есть на сайте, нужна сверка';
  if (journal?.done && journal.contractId === id(row)) return 'Уже загружен';
  if (row.productionNo || row.cancelledAt || row.activeArchiveVersion || row.stage !== 'new') return 'Уже в работе или архиве';
  if (!journal?.started || (journal.contractId && journal.contractId !== id(row))) return 'Уже есть на сайте';
  return '';
}

function checkOrder(order, doc, hash, expected) {
  if (!oid(id(order)) || (expected && id(order) !== expected) || order.clientUid !== uid(hash)
    || order.productionNo || order.deletedAt || order.cancelledAt || order.activeArchiveVersion || order.stage !== 'new'
    || clean(order.companyName) !== doc.company || clean(order.orderNo) !== clean(doc.orderNo)
    || clean(order.customer) !== clean(doc.customer) || !Array.isArray(order.lines)
    || clean(order.paymentForm) !== clean(doc.paymentForm) || clean(order.notes) !== clean(doc.notes)
    || String(order.shipDate || '').slice(0,10) !== (doc.shipDate || '')) throw stale();
  const lines = new Map();
  for (const line of order.lines) {
    const index = line.lineNo - 1;
    const source = doc.lines[index];
    if (!source || !oid(id(line)) || line.orderId !== id(order) || lines.has(index) || line.cancelledAt
      || line.clientUid !== uid(hash) + '-' + index || line.qty !== source.qty
      || textFields.some(k => clean(line[k]) !== clean(source[k]))) throw stale();
    lines.set(index, line);
  }
  return lines;
}

async function ensurePhoto(api, photo, hash, journal, save) {
  const digest = sha256(photo.bytes);
  const filename = 'max-' + hash + '-' + digest + '.' + photo.mime.split('/')[1];
  const entry = journal.photos[digest] ||= {};
  if (!entry.id && entry.pending) {
    // POST мог завершиться на сервере до обрыва. Второй оригинал вслепую не отправляем.
    const all = await api.get('/photos');
    const hits = (Array.isArray(all) ? all : all.items).filter(p => p.originalFilename === filename && p.variant === 'original' && !p.deletedAt);
    if (hits.length !== 1) throw fail('Не подтверждён результат загрузки фотографии. Проверьте оригинал перед повтором.');
    entry.id = id(hits[0]);
  }
  if (!entry.id) {
    const form = new FormData();
    form.set('file', new Blob([photo.bytes], {type:photo.mime}), filename);
    entry.pending = true;
    await save();
    try {
      const result = await api.post('/photos/upload', form);
      entry.id = id(result?.original) || id(result);
    } catch (error) {
      if (error.code === 'AUTH') { entry.pending = false; await save(); }
      throw error;
    }
  }
  if (!oid(entry.id)) throw stale();
  const meta = await api.get('/photos/' + entry.id);
  if (id(meta) !== entry.id || meta.variant !== 'original' || meta.parentPhotoId || meta.deletedAt
    || meta.originalFilename !== filename || meta.mimeType !== photo.mime || meta.sizeBytes !== photo.bytes.length
    || sha256(await api.original(meta.storageUrl, photo.bytes.length)) !== digest) throw fail('Оригинал фото на сайте не совпал с Excel.');
  entry.pending = false;
  await save();
  return entry.id;
}

async function transfer(api, doc, hash, journal, save) {
  journal.started = true;
  await save();
  if (!journal.contractId) {
    const {orderNo,customer,shipDate,notes,paymentForm} = doc;
    const header = await api.post('/salesorders', {orderNo, customer, companyName:doc.company, shipDate, notes, paymentForm,
      productionAssignment:'unassigned', stage:'new', requireFields:true, clientUid:uid(hash)});
    if (!oid(id(header)) || header.productionNo) throw stale();
    journal.contractId = id(header);
    await save();
  }
  const orderId = journal.contractId;
  if (!oid(orderId)) throw stale();
  const reload = async () => checkOrder(await api.get('/salesorders/' + orderId), doc, hash, orderId);
  let lines = await reload();
  for (const [i, line] of doc.lines.entries()) {
    if (lines.has(i)) continue;
    if (journal.lines[i]) throw stale();
    const { title, unit, qty, kind, color, notes } = line;
    const saved = await api.post('/incomes', { orderId, clientUid:uid(hash)+'-'+i, matchingMode:'manual',
      lineNo:i+1, title, unit, qty, kind, color, notes });
    if (!oid(id(saved))) throw stale();
    journal.lines[i] = id(saved);
    await save();
  }
  lines = await reload();
  if (lines.size !== doc.lines.length) throw stale();
  const verified = new Map();
  for (const [i, line] of doc.lines.entries()) {
    const row = lines.get(i);
    if (journal.lines[i] && journal.lines[i] !== id(row)) throw stale();
    journal.lines[i] = id(row);
    await save();
    for (const photo of photos(line)) {
      const digest = sha256(photo.bytes);
      if (!verified.has(digest)) verified.set(digest, await ensurePhoto(api, photo, hash, journal, save));
      const photoId = verified.get(digest);
      const current = (await reload()).get(i);
      if (id(current) !== id(row)) throw stale();
      if (!current.photoIds?.includes(photoId)) await api.post('/incomes/' + id(row) + '/photos', { photoId });
    }
  }
  lines = await reload();
  for (const [i, line] of doc.lines.entries()) {
    const saved = lines.get(i);
    if (id(saved) !== journal.lines[i] || photos(line).some(p => !saved.photoIds?.includes(verified.get(sha256(p.bytes))))) throw stale();
  }
  journal.done = true;
  await save();
  return { orderNo:doc.orderNo, lines:lines.size, photos:photoCount(doc) };
}

export function createMaxContracts({stateDir, connect = connectApi, files, parse} = {}) {
  let confirmation;
  return async function run({apiBase, owner, session, token, signal, confirmationId, hash, send}) {
    if (!owner) throw stale();
    const prior = confirmation;
    confirmation = null;
    if (send && (!prior || prior.id !== confirmationId || prior.owner !== owner || prior.session !== session || prior.target !== apiBase
      || prior.expires <= Date.now() || !prior.hashes.has(hash))) throw stale();
    const api = connect({apiBase,token,signal});
    const dir = path.join(stateDir, 'max-contracts', sha256(apiBase));
    await fs.mkdir(dir, {recursive:true, mode:0o700});
    const release = await lock(dir);
    let unlockQueue;
    try {
      const source = files || await import('./max-orders.mjs');
      try { unlockQueue = await source.lockOrderQueue?.(); }
      catch { throw fail('Сначала завершите получение заказов из MAX. Если оно прервалось, запустите его ещё раз.'); }
      const decode = parse || (await import('./max-order-xlsx.mjs')).parseOrderWorkbook;
      const queue = await source.listOrderFiles();
      const items = [], counts = new Map(), unreadable = new Set();
      let selected;
      const rows = queue.length ? await registry(api) : [];
      for (const file of queue) {
        if (!/^[\da-f]{64}$/.test(file.hash)) throw stale();
        const bytes = await source.readOrderFile(file.hash);
        if (sha256(bytes) !== file.hash) throw stale();
        const journalFile = path.join(dir, file.hash + '.json');
        const journal = await readJson(journalFile) || {owner,photos:{},lines:{}};
        let doc;
        try { doc = await decode(bytes); validate(doc); }
        catch (error) {
          const hint = file.name.match(/№\s*(\d+)/u)?.[1];
          if (hint) unreadable.add(number(hint));
          items.push({name:file.name, reason:error instanceof Review || error.code === 'MAX_CONTRACT'
            ? error.message : 'Не удалось разобрать весь Excel. Нужна ручная сверка.'});
          continue;
        }
        if (file.hash === hash) selected = {doc, journal, journalFile};
        const k = key(doc);
        counts.set(k, (counts.get(k) || 0) + 1);
        if (journal.owner !== owner && !journal.done) {
          items.push({name:'Договор MAX', reason:'Загрузку начал другой сотрудник. Обратитесь к нему.'});
          continue;
        }
        items.push({hash:file.hash, key:k, orderNo:doc.orderNo, customer:doc.customer, company:doc.company,
          reason:file.conflict ? 'Изменилось вложение MAX, нужна сверка' : classify(doc,file.hash,rows,journal),
          resume:!!journal.started, photos:photoCount(doc),
          lines:doc.lines.map(l=>({title:l.title,qty:l.qty,unit:l.unit,photos:photos(l).length}))});
      }
      for (const item of items) if (counts.get(item.key)>1 || unreadable.has(number(item.orderNo).match(/^\d+/)?.[0])) {
        item.reason = 'Несколько редакций в MAX, нужна сверка';
      }
      const hashes = new Set(items.filter(i=>!i.reason).map(i=>i.hash));
      if (!send) {
        confirmation = {id:randomUUID(), owner, session, target:apiBase, expires:Date.now()+600000, hashes};
        return { items, confirmationId:confirmation.id, target:apiBase };
      }
      if (!selected || !hashes.has(hash)) throw stale();
      const {doc,journal,journalFile} = selected;
      // После потери ответа на создание шапки читаем существующий договор до любых новых POST.
      if (journal.started && !journal.contractId) {
        journal.contractId = id(rows.find(r => r.clientUid === uid(hash)));
        if (journal.contractId) checkOrder(await api.get('/salesorders/' + journal.contractId), doc, hash, journal.contractId);
      }
      return await transfer(api, doc, hash, journal, () => jsonAtomic(journalFile,journal));
    } finally { try { await unlockQueue?.(); } finally { await release(); } }
  };
}
