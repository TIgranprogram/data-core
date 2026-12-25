import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceSourceRecord, registerInvoiceSource, makeInvoicePayload, decideInvoice, bindInvoiceSupplier } from './api.mjs';
import { IntakeError, sha256 } from './store.mjs';
import { confirmInvoiceParties, invoiceOrigins } from './invoice-supplier.mjs';

const origin = { source: 'MAX', group: 'Учебная группа', groupId:'g1', messageId:'private-id', attachmentId:'f1',
  text: 'Текст переписки', url: 'https://example.invalid' };
const bytes = Buffer.from('учебный оригинал');
const doc = { hash: sha256(bytes), bytes, parties:{ payerCompanyId:'a'.repeat(24), supplierId:'b'.repeat(24) },
  proposal:{ kind:'supplier_invoice', number:'30/11-02', date:'2026-11-30', currency:'RUB', gross:169000,
    vat:{ mode:'included', rate:22, amount:30475.41 },
    lines:[92,84,84].map((qty,i) => ({title:'Позиция '+i, qty, unit:'шт', unitPrice:650, amount:qty*650})) } };

test('C284 — контрольный пример, только очередь, без переписки и вложений', async () => {
  const calls = [];
  await registerInvoiceSource({post: (...args) => calls.push(args)}, doc, origin);
  assert.equal(calls.length, 1);
  const [[path, data]] = calls;
  assert.equal(path, '/supply/imports/register');
  assert.equal(data.amount, data.lines.reduce((a,l) => a+l.amount,0));
  assert.equal(data.vatAmount, 30475.41);
  assert.doesNotMatch(JSON.stringify(data), /example|переписки|private-id|оригинал/);
  assert.deepEqual(invoiceSourceRecord(doc, origin), data);
  assert.equal(invoiceSourceRecord(doc, {...origin,fileName:'Счёт № 10.pdf'}).fileName,'Счёт № 10.pdf');
  for (const fileName of ['../scan.pdf','https://example.invalid/invoice.pdf','личная переписка.txt']) {
    assert.equal(invoiceSourceRecord(doc, {...origin,fileName}).fileName,undefined);
  }
  assert.notEqual(invoiceSourceRecord(doc,{...origin, messageId:'m2'}).sourceId,data.sourceId);
  assert.throws(() => invoiceSourceRecord({...doc,bytes:Buffer.from('другой')}, origin));
  assert.throws(() => invoiceSourceRecord({...doc,proposal:{kind:'contract'}},origin));
  assert.equal(invoiceSourceRecord({...doc,proposal:{...doc.proposal,lines:[{}]}},origin).issue,'lines');
  assert.equal(makeInvoicePayload(doc).materialPlan,undefined);
  const materialPlan = [{rowKey:'1',verified:true,article:'Г-01'}];
  assert.deepEqual(makeInvoicePayload({...doc,materialPlan}).materialPlan,materialPlan);
});
const seller = { name: 'ООО «СТИЛМАН»', inn: '7707083893' };
const buyer = { name: 'ООО Наша', inn: '7702070139', id: doc.parties.payerCompanyId, isOurCompany: true };
const vendor = { ...seller, name: 'ООО "СТИЛМАН"', id: doc.parties.supplierId, type: ['supplier'] };
const proposal = { ...doc.proposal, seller, buyer };

function directory(rows = []) {
  const orgs = [buyer, ...rows];
  const posts = [];
  return {
    orgs, posts,
    async get(path, query, absent) {
      if (path === '/supply/invoices/intake/c169-' + doc.hash && absent) return null;
      assert.equal(path, '/organizations');
      const items = orgs.filter(o => o.inn === query.search || !/^\d+$/.test(query.search));
      return { items, total: items.length };
    },
    async post(path, body) {
      posts.push({ path, body });
      if (!orgs.includes(vendor)) orgs.push(vendor);
      return { id: 'c'.repeat(24) };
    },
  };
}

test('C371 · MAX создаёт по подтверждённым реквизитам только через реестр, повтор получает ID', async () => {
  const api = directory([{...vendor, inn:'500100732259', id:'f'.repeat(24)}]);
  const { parties } = await decideInvoice(api, proposal);
  assert.deepEqual(parties.pendingSupplier, seller);
  assert.equal(api.posts.length, 0);
  const draft = { ...doc, proposal, parties };
  assert.deepEqual(await confirmInvoiceParties(api, draft, bytes, [origin]), doc.parties);
  assert.equal(api.posts.length, 1);
  const [{ path, body }] = api.posts;
  assert.equal(path, '/supply/imports/register');
  assert.equal(body.supplierId, undefined);
  assert.equal(body.supplierInn, seller.inn);
  assert.equal(body.supplierName, seller.name);
  assert.deepEqual((await decideInvoice(api, proposal)).parties, doc.parties);
  assert.equal(api.posts.length, 1);
  const pending = { ...api, post: async () => ({ id: 'c'.repeat(24), supplierPending: true }) };
  await assert.rejects(confirmInvoiceParties(pending, draft, bytes, [origin]), /не подтверждён в реестре/);
  await assert.rejects(confirmInvoiceParties(api, draft, Buffer.from('подмена'), [origin]));
  await assert.rejects(confirmInvoiceParties(api, draft, bytes, [{ ...origin, attachmentId: '' }]));
  assert.equal(api.posts.length, 1);
});

test('C371 · при обрыве после записи перечитываем поставщика, при гонке выбираем один ID', async () => {
  const api = directory();
  const { parties } = await decideInvoice(api, proposal);
  const draft = { ...doc, proposal, parties };
  api.post = async (path, body) => {
    assert.equal(path, '/organizations');
    assert.deepEqual(body, { ...seller, type: ['supplier'], isOurCompany: false });
    if (api.orgs.includes(vendor)) throw new IntakeError('QUESTION', 'ИНН уже занят');
    api.orgs.push(vendor);
    throw new IntakeError('API_UNAVAILABLE', 'Потерян ответ');
  };
  const ids = await Promise.all([bindInvoiceSupplier(api, draft),bindInvoiceSupplier(api, draft)]);
  assert.deepEqual(ids, [doc.parties, doc.parties]);
  assert.equal(api.orgs.filter(o => o.inn === seller.inn).length, 1);
});

test('C371 · не переименовываем, не приписываем роль и не создаём при конфликте реквизитов', async () => {
  const { parties } = await decideInvoice(directory(), proposal);
  for (const rows of [[vendor, vendor], [{...vendor,isOurCompany:true}], [{...vendor,type:[]}],
    [{...vendor,isActive:false}], [{...vendor,deletedAt:new Date()}], [{...vendor,name:'Иная фирма'}], [{...vendor,inn:''}]]) {
    const api = directory(rows);
    await assert.rejects(bindInvoiceSupplier(api, { ...doc, proposal, parties }));
    assert.equal(api.posts.length, 0);
  }
  await assert.rejects(decideInvoice(directory(), { ...proposal, seller: { ...seller, inn:'0000000000' } }));
  await assert.rejects(decideInvoice(directory(), { ...proposal, gross: 1 }));
  for (const name of ['ООО', 'ООО «Не указан»', 'Продавец']) {
    await assert.rejects(decideInvoice(directory(), { ...proposal, seller: { ...seller, name } }));
  }
  await assert.rejects(invoiceOrigins({ root: import.meta.dirname }, { name:'MAX-' + doc.hash.slice(0,16) + '-test.pdf' }, doc.hash));
});

test('C371 · обычный PDF с чужим названием не записывается, псевдонимы допустимы', async () => {
  const other = { ...vendor, name: 'Чужой поставщик' };
  const api = directory([other]);
  await assert.rejects(decideInvoice(api, proposal), /название/);
  await assert.rejects(confirmInvoiceParties(api, { ...doc, proposal }, bytes, []), /название/);
  assert.deepEqual(api.posts, []);
  for (const field of ['shortName', 'fullName']) {
    const alias = directory([{ ...other, [field]: 'ооо  "Стилман"' }]);
    assert.deepEqual(await confirmInvoiceParties(alias, { ...doc, proposal }, bytes, []), doc.parties);
  }
});

test('C371 · прежний SHA с новым ИНН или потерянный ответ не создают карточку', async () => {
  for (const receipt of [{ sourceSha256: doc.hash }, undefined, new IntakeError('API_UNAVAILABLE', 'Обрыв')]) {
    const api = directory();
    const { parties } = await decideInvoice(api, proposal);
    const get = api.get;
    let searched = false;
    api.get = async (path, query, absent) => {
      if (path === '/organizations') return get(path, query);
      assert.equal(path, '/supply/invoices/intake/c169-' + doc.hash);
      assert.equal(absent, true);
      searched = true;
      if (receipt instanceof Error) throw receipt;
      return receipt;
    };
    await assert.rejects(confirmInvoiceParties(api, { ...doc, proposal, parties }, bytes, []));
    assert.equal(searched, true);
    assert.deepEqual(api.posts, []);
  }
});
