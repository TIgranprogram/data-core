import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceSourceRecord, registerInvoiceSource, makeInvoicePayload } from './api.mjs';
import { sha256 } from './store.mjs';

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
