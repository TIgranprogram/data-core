import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reviewStatus, saveDraft } from './analysis.mjs';
import { processMaxInvoices } from './max-confirmation.mjs';
import { groupEvidence, maxGroups, preserveOldSnapshot, resolveAppearance, sourceTime, withOccurrence } from './max-origin-date.mjs';
import { prepareBatch, run, sendBatch, sendReviewCases } from './index.mjs';
import { IntakeError, jsonAtomic, openRoot, saveArrival, sha256, uid } from './store.mjs';

const owner = 'manager';
const target = 'http://127.0.0.1:3102/api';
const endpoint = '/supply/document-review/cases';
const supplierId = '111111111111111111111111';
const caseId = '0123456789abcdef01234567';
const proposal = { kind: 'supplier_invoice', number: '12/01', date: '2026-11-01', gross: 100, seller: { name: 'Учебная организация' } };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-review-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = await openRoot(root);
  const options = { root, apiBase: target, owner };
  const posts = [];
  const api = {
    async get(route) {
      if (route === '/auth/me') return { id: owner, role: 'manager', canMoney: true };
      assert.equal(route, '/supply/invoices');
      return { items: [], total: 0 };
    },
    async post(route, body) {
      assert.equal(route, endpoint);
      posts.push(structuredClone(body));
      return { ...body, id: caseId, revision: 1 };
    },
  };
  async function add(label, { max = true, state = 'checked', kind = 'supplier_invoice', issues = [], original = true, ownerId = owner, targetUrl = target } = {}) {
    const name = label + '.pdf', bytes = Buffer.from('%PDF-1.4\n' + label), hash = sha256(bytes);
    const entry = { workflow: 'c171', name, hash, arrivalId: uid(), batchId: uid(), createdAt: new Date().toISOString(),
      state: state === 'checked' ? 'ready' : 'question', reviewOwner: ownerId, reviewTarget: targetUrl };
    await fs.mkdir(path.join(store.folders[entry.state], entry.arrivalId));
    if (original) await fs.writeFile(path.join(store.folders[entry.state], entry.arrivalId, name), bytes);
    await saveArrival(store, entry);
    await saveDraft(store, { workflow: 'c171', hash, owner: ownerId, target: targetUrl, version: 1, issues, kind, state, autoDispatch: true,
      ...(kind === 'supplier_invoice' ? { proposal, parties: { supplierId, payerCompanyId: '222222222222222222222222' } } : {}) });
    if (max) {
      const receipts = path.join(root, '.max-invoices');
      await fs.mkdir(receipts, { recursive: true });
      await jsonAtomic(path.join(receipts, hash + '.json'), { name, size: bytes.length, caption: 'оплачено и получено' });
    }
    return entry;
  }
  return { root, store, options, posts, api, dependencies: { connect: () => api }, add };
}

test('MAX не попадает в учёт через подготовку, автомат, старое подтверждение и прежний обработчик', async t => {
  const { root, options, posts, dependencies, add } = await fixture(t);
  const entry = await add('исторический');
  for (const automatic of [false, true]) {
    const result = await prepareBatch({ ...options, automatic }, dependencies);
    assert.equal(result.items.length, 0);
    assert.match(result.problems[0].message, /разбор/i);
  }
  const confirmationId = uid();
  await jsonAtomic(path.join(root, '.intake', 'confirmation.json'), { id: confirmationId, target, owner, items: [entry] });
  assert.equal((await sendBatch({ ...options, confirmationId }, dependencies)).uploaded, 0);
  assert.equal((await run(options, dependencies)).stopped.code, 'REVIEW_REQUIRED');
  assert.deepEqual(posts, []);
});

test('на сайт уходят только реквизиты, причина и устойчивый ключ одного владельца и контура', async t => {
  const { root, options, posts, dependencies, add } = await fixture(t);
  const invoice = await add('счёт с закрытой перепиской');
  const act = await add('акт', { kind: 'acceptance', state: 'question' });
  const damaged = await add('утрачен', { original: false });
  const local = await add('неизвестный', { max: false, kind: null, state: 'question' });
  await add('другой владелец', { ownerId: 'другой' });
  await add('другой контур', { targetUrl: 'http://127.0.0.1:3103/api' });
  assert.deepEqual(await sendReviewCases({ ...options, maxOnly: true }, dependencies), { sent: 3, problems: [] });
  assert.deepEqual(posts.find(v => v.sourceKey === invoice.hash), { source: 'max', sourceKey: invoice.hash, kind: 'invoice',
    reason: 'payment', supplier: proposal.seller.name, number: proposal.number, date: proposal.date });
  assert.equal(posts.find(v => v.sourceKey === act.hash).reason, 'allocation');
  assert.equal(posts.find(v => v.sourceKey === damaged.hash).reason, 'conflict');
  assert.deepEqual(await sendReviewCases(options, dependencies), { sent: 1, problems: [] });
  assert.deepEqual(posts.find(v => v.sourceKey === local.hash), { source: 'pult', sourceKey: local.hash, kind: 'unknown', reason: 'identify' });
  const report = await reviewStatus({ root, owner, target });
  assert.equal(report.items.filter(row => row.reviewCaseId === caseId && row.caseHandoff === 'sent').length, 4);
  assert.deepEqual(await sendReviewCases(options, dependencies), { sent: 0, problems: [] });
});

test('похожий номер, потеря ответа и повтор той же карточки после смены доказательств', async t => {
  const { root, options, api, posts, dependencies, add } = await fixture(t);
  await add('неоднозначный номер');
  const get = api.get.bind(api), post = api.post.bind(api);
  api.get = async route => route === '/supply/invoices' ? { items: [{ supplierId, no: '1201' }], total: 1 } : get(route);
  api.post = async (...args) => {
    await post(...args);
    throw new IntakeError('API_UNAVAILABLE', 'ответ потерян');
  };
  await assert.rejects(sendReviewCases(options, dependencies), { code: 'API_UNAVAILABLE' });
  assert.equal((await reviewStatus({ root, owner, target })).items[0].caseHandoff, 'pending');
  api.get = get;
  api.post = post;
  assert.equal((await sendReviewCases(options, dependencies)).sent, 1);
  assert.equal(posts[0].reason, 'duplicate');
  assert.deepEqual(posts[0], posts[1]);
});

test('точный источник: только полный финансовый итог сайта переводит вопрос с оплаты на приёмку', async t => {
  const paid = { paymentState: 'paid', reconciliationRequired: false, balanceDue: 0, sourceBalance: 0, paidAmount: 100, sourcePaidAmount: 100 };
  const pending = { invoiceId: caseId, status: 'ordered' }, received = { invoiceId: caseId, status: 'received' };
  for (const [label, facts, reason] of [
    ['известна полная предоплата', { ...paid, requests: [pending] }, 'receipt'],
    ['неизвестна поставка', paid, 'receipt'],
    ['частичная приёмка', { ...paid, requests: [pending, received] }, 'receipt'],
    ['приёмка всех строк', { ...paid, requests: [received] }, 'allocation'],
    ['частичная оплата', { ...paid, paymentState: 'partial', paidAmount: 70, sourcePaidAmount: 70, balanceDue: 30, requests: [received] }, 'payment'],
    ['оплата без суммы', { status: 'paid', requests: [received] }, 'payment'],
    ['неясна дата оплаты', { ...paid, paymentState: 'date_required', requiresPaymentDate: true }, 'payment'],
    ['несходящиеся суммы', { ...paid, paidAmount: 99 }, 'conflict'],
    ['нужна сверка', { ...paid, reconciliationRequired: true }, 'conflict'],
    ['чужая строка', { ...paid, requests: [{ ...received, invoiceId: supplierId }] }, 'conflict'],
    ['видна только часть', { ...paid, partial: true, requests: [received] }, 'duplicate'],
  ]) {
    const { options, api, posts, dependencies, add } = await fixture(t);
    const entry = await add(label);
    const originalGet = api.get.bind(api);
    const row = { partial: false, id: caseId, supplierId, payerCompanyId: '222222222222222222222222', no: proposal.number,
      date: proposal.date, currency: 'RUB', amount: 100, intakeSourceSha256: entry.hash, ...facts };
    api.get = async route => {
      if (route === '/supply/invoices') return { items: [row], total: 1 };
      if (route === '/supply/invoices/' + caseId) return row;
      return originalGet(route);
    };
    assert.deepEqual(await sendReviewCases(options, dependencies), { sent: 1, problems: [] }, label);
    assert.equal(posts[0].reason, reason, label);
  }
});

test('номер заказа только из единой подтверждённой связи всех действующих позиций точного счёта', async t => {
  const line = { invoiceId: caseId, salesOrderId: '333333333333333333333333', hasOrder: true, productionNo: '24-26', status: 'ordered' };
  for (const [label, lines, expected] of [
    ['один заказ', [line, { ...line, status: 'received' }], '24-26'],
    ['разные заказы с одним номером', [line, { ...line, salesOrderId: '444444444444444444444444' }], undefined],
    ['свободное назначение', [line, { invoiceId: caseId, orderLabel: '24-26' }], undefined],
    ['номер договора', [{ ...line, productionNo: null, orderNo: '24-26' }], undefined],
    ['ссылка без карточки', [{ ...line, hasOrder: false }], undefined],
    ['позиция чужого счёта', [{ ...line, invoiceId: supplierId }], undefined],
  ]) {
    const { root, options, api, posts, dependencies, add } = await fixture(t);
    const entry = await add(label);
    const originalGet = api.get.bind(api);
    const row = { partial: false, id: caseId, supplierId, payerCompanyId: '222222222222222222222222', no: proposal.number,
      date: proposal.date, amount: proposal.gross, intakeSourceSha256: entry.hash, requests: lines };
    api.get = async route => route === '/supply/invoices' ? { items: [row], total: 1 }
      : route === '/supply/invoices/' + caseId ? row : originalGet(route);
    assert.equal((await sendReviewCases(options, dependencies)).sent, 1, label);
    assert.equal(posts[0].order, expected, label);
    assert.equal((await reviewStatus({ root, owner, target })).items[0].caseHandoff, 'sent', label);
  }
});

const chats = [...maxGroups.keys()];
const oldAt = '2026-11-30T20:59:59.000Z', newAt = '2026-11-30T21:00:00.000Z';

test('граница московского дня, раннее появление сохраняется при повторе и между группами', () => {
  const hash = 'a'.repeat(64), history = [...maxGroups.values()].map(code => ({ code, older:new Map(), fullyDated:true }));
  let receipt = {groups:chats};
  receipt = withOccurrence(receipt,{group:chats[0],at:'2026-12-01T00:00:00+03:00',messageId:'new'});
  assert.deepEqual(resolveAppearance(hash,receipt,history),{ appearedAt:newAt,stage:'awaiting_receipt' });
  assert.equal(resolveAppearance(hash,receipt,[{...history[0],fullyDated:false},history[1]]),null);
  receipt = withOccurrence(receipt,{group:chats[1],at:oldAt,messageId:'old'});
  receipt = withOccurrence(receipt,{group:chats[1],at:newAt,messageId:'repeat'});
  assert.deepEqual(resolveAppearance(hash,receipt,history),{appearedAt:oldAt,stage:'received_direct'});
  assert.equal(sourceTime('30.11.2026'),null);
  assert.equal(sourceTime('2026-12-01T00:00:00'),null);
  assert.equal(sourceTime('2026-11-31T12:00:00Z'),null);
});

test('архивный срез двух групп подтверждает только точную квитанцию и переживает перезапись отчёта', async t => {
  const {store,root} = await fixture(t), [group] = chats, hash = 'b'.repeat(64);
  const file = path.join(root,'.intake','max-audit-'+sha256(group).slice(0,12)+'.json');
  await jsonAtomic(file,{group,readable:true,listedAt:oldAt,checkedAt:oldAt,rows:[
    {count:1,state:'сверено',hashes:[hash]},{count:2,state:'совпадение имён',hashes:['c'.repeat(64)]}
  ]});
  await preserveOldSnapshot(store,group);
  await jsonAtomic(file,{group,readable:true,listedAt:newAt,checkedAt:newAt,rows:[]});
  assert.deepEqual([...(await groupEvidence(store,group)).older],[[hash,oldAt]]);
});

async function businessFixture(t, {at = oldAt, full = true, existing = false} = {}) {
  const box = await fixture(t);
  const row = await box.add('учебный счёт'), supplierRow = {title:'Гайка',unit:'шт',qty:2,unitPrice:50,amount:100};
  await saveDraft(box.store,{workflow:'c171',hash:row.hash,owner,target,kind:'supplier_invoice',version:1,state:'checked',issues:[],
    proposal:{...proposal,date:'2024-01-01',currency:'RUB',vat:{mode:'none',rate:null,amount:null},lines:[supplierRow]},
    parties:{supplierId,payerCompanyId:'222222222222222222222222'}});
  const receipt = path.join(box.root,'.max-invoices',row.hash+'.json'), source = JSON.parse(await fs.readFile(receipt,'utf8'));
  await jsonAtomic(receipt,withOccurrence({...source,groups:chats},{group:chats[0],at,messageId:'id'}));
  if (full) for (const group of chats) await jsonAtomic(path.join(box.root,'.intake','max-'+sha256(group).slice(0,12)+'.json'), {group,completeDatedHistoryThrough:newAt});
  const site = {id:caseId,no:proposal.number,date:'2024-01-01',amount:100,currency:'RUB',supplierId,
    payerCompanyId:'222222222222222222222222',partial:false,version:2,vatMode:'none',calculatedVatAmount:0,requests:[
      {...supplierRow,id:'555555555555555555555555',invoiceId:caseId,lineAmount:100,priceHint:100,vatMode:'none',sourceUnitPrice:50,sourceLineAmount:100}]};
  site.financialLines = { [site.requests[0].id]: {sourceUnitPrice:50,sourceLineAmount:100} };
  const originalGet = box.api.get.bind(box.api);
  box.api.get = async route => route === '/supply/invoices' ? {items:existing?[site]:[],total:existing?1:0} :
    route === '/supply/invoices/'+caseId ? site : originalGet(route);
  box.api.post = async (route,input) => {
    assert.equal(route,existing ? '/supply/invoices/'+caseId+'/max-confirmation' : '/supply/invoices/max-intake');
    assert.equal(input.fileId,undefined); assert.equal(input.text,undefined);
    box.posts.push(structuredClone(input));
    const old=Date.parse(input.appearedAt)<Date.parse(newAt);
    return { invoiceId:caseId,sourceKey:row.hash,sourceSha256:row.hash,appearedAt:input.appearedAt,
      stage:old?'received_direct':'awaiting_receipt',...(old&&{receivedDate:'2026-11-30'}) };
  };
  const apply = (mode,confirmationId) => processMaxInvoices({...box.options,mode,confirmationId},box.dependencies);
  return {...box,site,row,apply};
}

test('старый архив: просмотр без записи, применение найденного или отсутствующего счёта по неизменной пачке; повтор', async t => {
  for (const existing of [true,false]) {
    const {apply,posts,row} = await businessFixture(t,{existing});
    assert.equal((await apply('automatic')).confirmed,0);
    const preview = await apply('preview');
    assert.equal(preview.items.length,1); assert.equal(preview.items[0].stage,'received_direct'); assert.deepEqual(posts,[]);
    assert.equal((await apply('apply',preview.id)).confirmed,1);
    assert.equal(posts[0].sourceSha256,row.hash); assert.equal(posts[0].appearedAt,oldAt);
    assert.equal(!!posts[0].lines,!existing);
    assert.deepEqual(posts[0].expectedLines, existing ? [{ id:'555555555555555555555555',title:'Гайка',qty:2,unit:'шт',priceHint:100,sourceUnitPrice:50,sourceLineAmount:100 }] : undefined);
    assert.equal(posts[0].expectedVersion,existing ? 2 : undefined);
    assert.equal((await apply('apply',preview.id)).confirmed,0);
    assert.equal(posts.length,1);
  }
});

test('изменённые строки после предпросмотра, неизвестная дата и неполная история не создают платежа', async t => {
  const {apply,site,posts} = await businessFixture(t,{existing:true});
  const preview = await apply('preview'); site.requests[0].qty = 7;
  await assert.rejects(apply('apply',preview.id),/проверьте|свер|измен|уже есть/i);
  assert.equal(posts.length,0);
  for (const options of [{at:newAt,full:false},{at:'10:00',full:true}]) {
    const scenario = await businessFixture(t,options);
    assert.equal((await scenario.apply('automatic')).problems.length,1);
    assert.deepEqual(scenario.posts,[]);
  }
});

test('спорная карточка имеет только коды подтверждённых групп и переживает повтор по существующей квитанции', async t => {
  const {options,dependencies,api,row} = await businessFixture(t,{at:'14:32'});
  const calls = [];
  api.post = async (route,input) => {
    assert.equal(route,endpoint);
    calls.push(input);
    return {id:caseId,source:input.source,sourceKey:input.sourceKey,revision:1};
  };
  assert.equal((await sendReviewCases({...options,conflictingHashes:[row.hash]},dependencies)).sent,1);
  assert.deepEqual(calls[0].sourceGroups,['sportin-yug','sportstroyug']);
  assert.equal(calls[0].reason,'conflict');
  assert.equal((await sendReviewCases(options,dependencies)).sent,0);
});

test('итог 120: сверяются вид НДС, ставка, сумма, исходная цена и сумма строк, версия финансовой карточки', async t => {
  for (const scenario of ['подтверждено','другой режим','иная ставка','иная сумма','нет режима','нет исходной цены','иной исходный итог','нет версии']) {
    const {store,row,site,apply,posts} = await businessFixture(t,{existing:true});
    const vat = {mode:'included',rate:20,amount:20};
    const line = {title:'Гайка',unit:'шт',qty:2,unitPrice:60,amount:120};
    await saveDraft(store,{workflow:'c171',hash:row.hash,owner,target,kind:'supplier_invoice',version:1,state:'checked',issues:[],
      proposal:{...proposal,date:'2024-01-01',currency:'RUB',gross:120,vat,lines:[line]},parties:{supplierId,payerCompanyId:site.payerCompanyId}});
    Object.assign(site,{amount:120,vatMode:'included',vatRate:20,declaredVatAmount:20,calculatedVatAmount:20});
    Object.assign(site.requests[0],{qty:2,sourceUnitPrice:60,sourceLineAmount:120,priceHint:120,vatMode:'included',vatRate:20});
    const stored=site.financialLines[site.requests[0].id];
    Object.assign(stored,{sourceUnitPrice:60,sourceLineAmount:120});
    if (scenario === 'другой режим') site.vatMode='none';
    if (scenario === 'иная ставка') site.vatRate=10;
    if (scenario === 'иная сумма') site.declaredVatAmount=0;
    if (scenario === 'нет режима') delete site.vatMode;
    if (scenario === 'нет исходной цены') delete stored.sourceUnitPrice;
    if (scenario === 'иной исходный итог') stored.sourceLineAmount=99;
    if (scenario === 'нет версии') delete site.version;
    const preview=await apply('preview');
    assert.equal(preview.items.length,scenario === 'подтверждено' ? 1 : 0,scenario);
    if (preview.items.length) {
      await apply('apply',preview.id);
      assert.deepEqual([posts[0].expectedVersion,posts[0].vatMode,posts[0].vatRate,posts[0].vatAmount],[2,'included',20,20]);
    } else { assert.equal(preview.problems.length,1); assert.equal(posts.length,0); }
  }
});

test('совпавшие байты позволяют дополнить пустые старые финансовые поля, явное противоречие блокирует команду', async t => {
  for (const binding of ['digest','file','explicit-conflict']) {
    const {row,site,api,apply,posts} = await businessFixture(t,{existing:true});
    delete site.vatMode; delete site.calculatedVatAmount; delete site.financialLines;
    if (binding === 'file') {
      site.files=[{mime:'application/pdf',url:'/uploads/test.pdf'}];
      api.original=async () => Buffer.from('%PDF-1.4\nучебный счёт');
    } else site.intakeSourceSha256=row.hash;
    if (binding === 'explicit-conflict') site.financialLines={[site.requests[0].id]:{sourceUnitPrice:18}};
    const preview=await apply('preview');
    assert.equal(preview.items.length,binding === 'explicit-conflict' ? 0 : 1,binding);
    if (preview.items.length) {
      await apply('apply',preview.id);
      assert.equal(posts[0].expectedLines[0].sourceUnitPrice,50);
    } else assert.equal(posts.length,0);
  }
});

test('новый документ ровно в полночь МСК создаётся оплаченной атомарной командой, потеря ответа повторяет те же реквизиты', async t => {
  const {apply,api,posts} = await businessFixture(t,{at:newAt});
  const post = api.post;
  api.post = async (...args) => { await post(...args); throw new IntakeError('API_UNAVAILABLE','Ответ потерян'); };
  await assert.rejects(apply('automatic'),{code:'API_UNAVAILABLE'});
  api.post = post;
  assert.equal((await apply('automatic')).confirmed,1);
  assert.equal(posts[0].appearedAt,newAt);
  assert.deepEqual(posts[1],posts[0]);
  assert.equal((await apply('automatic')).confirmed,0);
  assert.equal(posts.length,2);
});
