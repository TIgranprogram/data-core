import { SupplyService } from '../../src/modules/supply/supply.service';
import { SupplyInvoiceService } from '../../src/modules/supply/supply-invoice.service';
import { FinanceService } from '../../src/modules/finance/finance.service';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C308 · привязка полученного счёта в одной операции', () => {
  let ctx: TestContext;
  let auth: ReturnType<typeof authHeader>;
  const payer = new Types.ObjectId(), supplier = new Types.ObjectId(), file = new Types.ObjectId();
  const url = '/api/supply/invoices/';
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const get = async (id: string) => (await http().get(url + id).set(auth).expect(200)).body;
  const patch = (id: string, dto: object) => http().patch(url + id).set(auth).send(dto);
  async function draft(extra: object = {}, count = 6) {
    const invoice = new Types.ObjectId();
    const ids = Array.from({ length: count }, () => new Types.ObjectId());
    await db().collection('supplyinvoices').insertOne({ _id: invoice, status: 'draft', supplierId: supplier, supplierName: 'Учебный поставщик',
      version: 3, amount: 0, fileIds: [file], deletedAt: null, ...extra });
    await db().collection('supplyrequests').insertMany(ids.map((_id, index) => ({ _id, invoiceId: invoice, status: 'ordered',
      title: 'Позиция ' + (index + 1), qty: 2, unit: 'шт', supplierId: supplier, deletedAt: null })));
    const dto = { issue: true, no: 'C308-' + invoice.toHexString().slice(-8), date: '2026-10-12', payerCompanyId: payer.toHexString(),
      deliveryDate: '2026-10-17', note: 'Доставка до обеда',
      attachment: { version: 3, clientUid: randomUUID(), lines: ids.map((id, i) => ({ id: id.toHexString(), amount: i ? i * 10 : 0 })) } };
    return { id: String(invoice), ids, dto };
  }
  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    auth = authHeader((await loginAsAdmin(ctx.app)).access);
    await db().collection('organizations').insertMany([{ _id: supplier, name: 'Учебный поставщик', inn: '9900308001' },
      { _id: payer, name: 'Плательщик', shortName: 'C308', isOurCompany: true, inn: '9900308002' }]);
    await db().collection('photos').insertOne({ _id: file, originalName: 'Счёт.pdf', storageUrl: '/uploads/c308.pdf' });
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('регистрирует шесть сумм, реквизиты и исходный файл; повтор не меняет версию и соседний документ', async () => {
    const { id, ids, dto } = await draft();
    const other = await draft();
    const old = await get(other.id);
    const [first, repeated] = await Promise.all([patch(id, dto), patch(id, dto)]);
    expect([first.status, repeated.status]).toEqual([200, 200]);
    const got = await get(id);
    expect(got).toMatchObject({ id, status: 'issued', amount: 150, no: dto.no, note: dto.note, payerCompanyId: String(payer), fileIds: [String(file)] });
    expect(got.date.slice(0, 10)).toEqual(dto.date);
    expect(got.deliveryDate.slice(0, 10)).toEqual(dto.deliveryDate);
    expect(got.requests.map((line: { id: string; priceHint: number }) => [line.id, line.priceHint]))
      .toEqual(ids.map((id, i) => [String(id), i * 10]));
    expect(got).not.toHaveProperty('attachmentReceipt');
    expect((await patch(id, dto).expect(200)).body.version).toBe(got.version);
    await patch(id, { ...dto, no: 'Другой номер' }).expect(409);
    expect(await get(other.id)).toEqual(old);
  });

  it('сохраняет финансовые условия и исходные валютные суммы, форму строки со ставкой и прежний файл', async () => {
    const { id, ids, dto } = await draft({ currency: 'USD', exchangeRate: 80, exchangeRateDate: '2026-10-01',
      exchangeRateSource: 'Договор', vatMode: 'included', vatRate: 20 }, 2);
    await db().collection('supplyinvoices').updateOne({ _id: new Types.ObjectId(id) }, { $set: { financialLines: {
      [String(ids[0])]: { sourceLineAmount: 12.50, vatMode: 'none' } } } });
    const body = { ...dto, attachment: { ...dto.attachment, lines: [{ id: String(ids[0]) }, { id: String(ids[1]), amount: 2.50 }] } };
    const got = (await patch(id, body).expect(200)).body;
    expect(got).toMatchObject({ id, amount: 1200, sourceAmount: 15, currency: 'USD', vatMode: 'included', fileIds: [String(file)] });
    expect(got.requests[0]).toMatchObject({ id: String(ids[0]), sourceLineAmount: 12.50, vatMode: 'none' });
    expect(got.requests[1]).toMatchObject({ id: String(ids[1]), sourceLineAmount: 2.50 });
  });

  it('выделяет доставку и проводит аванс, две складские приёмки и окончательный расчёт', async () => {
    const { id, ids: [row], dto } = await draft({}, 1);
    const second = await draft({ supplierId: new Types.ObjectId() }, 1);
    const untouched = await get(second.id);
    const material = (await http().post('/api/stock/items').set(auth).send({ name: 'Груз C308', categoryName: 'Крепёж', unit: 'шт' }).expect(201)).body.id;
    const order = String((await db().collection('salesorders').insertOne({orderNo: 'C308-доставка', companyId: payer, customer:'Проверка доставки', stage:'new', deletedAt:null})).insertedId);
    await db().collection('supplyrequests').updateOne({ _id: row }, { $set: { materialId: new Types.ObjectId(material), qty: 10, salesOrderId: new Types.ObjectId(order) } });
    const body = { ...dto, attachment: { ...dto.attachment, deliveryAmount: 150, lines: [{ id: String(row), amount: 1000 }] } };
    const saved = (await patch(id, body).expect(200)).body;
    expect(saved).toMatchObject({ status: 'issued', deliveryAmount: 150, deliveryAmountRub: 150, amount: 1150, balanceDue: 1150,
      requests: [{ id: String(row), lineAmount: 1000, unitPrice: 100 }] });
    expect((await patch(id, body).expect(200)).body.version).toBe(saved.version);
    await patch(id, { ...body, attachment: { ...body.attachment, deliveryAmount: 151 } }).expect(409);
    const ops = async () => (ctx.module.get(FinanceService) as any).ops('2026-10-01', '2026-10-31', [payer]);
    const pending = async () => (await ops()).invoices.filter((r: any) => r.invoiceId === id).map((r: any) => r.amount);
    const period = {from:'2026-10-01', to:'2026-10-31', org:String(payer)};
    const consumers = async (debt:number, expectedFacts: [string,number][], received:number) => {
      const read = async (path:string, query:object) => (await http().get('/api/' + path).set(auth).query(query).expect(200)).body;
      const cash = await read('finance/cashflow', period);
      expect(cash.pending.invoices.items.filter((r:any) => r.invoiceId === id).map((r:any) => r.amount)).toEqual(debt ? [debt] : []);
      expect(cash.days.flatMap((d:any) => d.ops.filter((op:any) => op.doc === dto.no).map((op:any) => [d.date, op.amount]))).toEqual(expectedFacts);
      const forecast = await read('finance/forecast',{today:'2026-10-12', days:30, org:String(payer)});
      expect(forecast.days.flatMap((d:any) => d.ops.filter((op:any) => op.invoiceId === id).map((op:any) => op.amount))).toEqual(debt ? [debt] : []);
      const facts = await read('finance/operations', {...period, salesOrderId:order, source:'invoice', sort:'date', dir:'asc'});
      expect(facts.items.map((f:any) => [f.date, f.amount])).toEqual(expectedFacts);
      const card = await read('salesorders/' + order, {});
      expect(card.supplyRequests).toHaveLength(1);
      expect(card.supplyRequests[0]).toMatchObject({id:String(row), orderedQty:10});
      expect(card.supplyRequests[0].receivedQty || 0).toBe(received);
      expect((await read('stock/items/' + material, {})).quantity).toBe(received);
    };
    await consumers(1150, [], 0);
    expect(await pending()).toEqual([1150]);
    const pay = async (amount: number, date: string) => {
      const payment = { clientUid: randomUUID(), date, amount };
      for (let i = 0; i < 2; i++) await http().post(url + id + '/payments').set(auth).send(payment).expect(200);
    };
    await pay(400, '2026-10-13');
    expect(await pending()).toEqual([750]);
    await consumers(750, [['2026-10-13',400]], 0);
    const part = { qty: 4, partial: true, clientUid: randomUUID() };
    for (let i = 0; i < 2; i++) await http().post('/api/supply/requests/' + String(row) + '/receive').set(auth).send(part).expect(200);
    expect(await get(id)).toMatchObject({ balanceDue: 750, requests: [{ receivedQty: 4, orderedQty: 10, unitPrice: 100 }] });
    await consumers(750, [['2026-10-13',400]], 4);
    await http().post(url + id + '/receive').set(auth).send({ requestIds: [String(row)] }).expect(200);
    await consumers(750, [['2026-10-13',400]], 10);
    expect(await get(id)).toMatchObject({ balanceDue: 750, paidAmount: 400, requests: [{ receivedQty: 10, orderedQty: 10, lineAmount: 1000, unitPrice: 100 }] });
    const moves = await db().collection('stockmovements').find({ documentRef: 'SupplyRequest:' + String(row) }).sort({ _id: 1 }).toArray();
    expect(moves.map(x => [x.type, x.qty])).toEqual([['in', 4], ['in', 6]]);
    await pay(750, '2026-10-14');
    expect(await get(id)).toMatchObject({ paymentState: 'paid', amount: 1150, balanceDue: 0, paidAmount: 1150, paymentsTotal: 2 });
    expect(await pending()).toEqual([]);
    await consumers(0, [['2026-10-13',400],['2026-10-14',750]], 10);
    expect((await ops()).ops.filter((r: any) => r.doc === dto.no).map((r: any) => r.amount).sort((a: number,b: number) => a-b)).toEqual([400,750]);
    const ledger = await db().collection('supplyinvoicepayments').find({ invoiceId: new Types.ObjectId(id), state: 'active' }).sort({date: 1}).toArray();
    expect(ledger.map(x => [x.amount, String(x.allocations[0].requestId), x.allocations[0].amountRub])).toEqual([[400, String(row), 400], [750, String(row), 750]]);
    expect(await get(second.id)).toEqual(untouched);
  });

  it('учитывает доставки в предпросмотре и при объединении двух рублёвых счетов', async () => {
    const a = await draft({}, 1), b = await draft({}, 1);
    for (const [sample, fee] of [[a, 10],[b, 20]] as const) {
      await patch(sample.id, {...sample.dto, attachment:{...sample.dto.attachment, deliveryAmount:fee, lines:[{id:String(sample.ids[0]), amount:100}]}}).expect(200);
    }
    const preview = await http().get(url + a.id + '/merge-preview').query({targetId:b.id}).set(auth).expect(200);
    expect(preview.body.resultAmount).toMatchObject({append:230, replaceLines:110});
    const result = await http().post(url + a.id + '/merge').set(auth).send({targetId:b.id, strategy:'append'}).expect(200);
    expect(result.body.invoice).toMatchObject({amount:230, sourceAmount:230, deliveryAmount:30, balanceDue:230});
    expect(result.body.invoice.requests.map((r:any) => r.lineAmount)).toEqual([100,100]);
  });

  it('показывает в карточке и итоге списка долю доставки по доступному складу', async () => {
    const {id, ids, dto} = await draft({}, 2);
    const category = new Types.ObjectId(), hidden = new Types.ObjectId();
    const parent = new Types.ObjectId(), artA = new Types.ObjectId(), artB = new Types.ObjectId();
    await db().collection('expensearticles').insertMany([{_id:parent,name:'C308 закупка'}, {_id:artA,parentId:parent,name:'Товар А'}, {_id:artB,parentId:parent,name:'Товар Б'}]);
    await db().collection('supplyrequests').updateOne({ _id: ids[0] }, { $set: { categoryId: category, articleId:artA } });
    await db().collection('supplyrequests').updateOne({ _id: ids[1] }, { $set: { categoryId: hidden, articleId:artB } });
    await patch(id, { ...dto, attachment: { ...dto.attachment, deliveryAmount: 150, lines: ids.map((row, i) => ({ id: String(row), amount: i ? 800 : 200 })) } }).expect(200);
    await http().post(url + id + '/payments').set(auth).send({clientUid: randomUUID(), date:'2026-10-13', amount:400}).expect(200);
    for (const [article, amount] of [[artA,80],[artB,320]] as const) {
      const operations = (await http().get('/api/finance/operations').set(auth).query({from:'2026-10-13',to:'2026-10-13', source:'invoice',articleId:String(article), org:String(payer)}).expect(200)).body;
      expect(operations.items).toHaveLength(1);
      expect(operations.items[0].amount).toBe(amount);
    }
    const visible = String(category);
    const scope = {categoryIds:[visible], noCategory:false, zones:[{id:'C308', categoryIds:new Set([visible]), includeIds:new Set<string>(), excludeIds:new Set<string>(), noCategory:false}]};
    const service = ctx.module.get(SupplyInvoiceService);
    const expected = {partial:true, deliveryAmount:30, deliveryAmountRub:30, amount:230, paidAmount:80, balanceDue:150};
    expect(await service.get(id,scope)).toMatchObject({...expected, requests:[{invoiceAmount:null}]});
    expect(await ctx.module.get(SupplyService).get(String(ids[0]), scope)).toMatchObject({invoiceAmount:null});
    expect(await service.list({q:dto.no},scope)).toMatchObject({sum:230, items:[expected]});
  });

  it('считает доставку как итоговую услугу в валюте счёта даже при НДС сверху у товара', async () => {
    const {id, ids: [row], dto} = await draft({currency: 'USD', exchangeRate: 80, exchangeRateDate: '2026-10-01', exchangeRateSource: 'Договор', vatMode: 'excluded', vatRate: 20}, 1);
    const body = { ...dto, attachment: { ...dto.attachment, deliveryAmount: 12, lines: [{ id: String(row), amount: 100 }] } };
    expect((await patch(id, body).expect(200)).body).toMatchObject({ sourceAmount: 132, amount: 10560, deliveryAmount: 12, deliveryAmountRub: 960, calculatedVatAmount: 22,
      requests: [{ id: String(row), sourceGrossAmount: 120, accountingLineAmountRub: 9600 }] });
  });

  it('при конфликте состава, версии или дубле номера сохраняет предыдущие реквизиты и все суммы', async () => {
    const { id, dto } = await draft();
    const old = await get(id);
    await patch(id, { ...dto, attachment: { ...dto.attachment, lines: dto.attachment.lines.slice(1) } }).expect(409);
    await patch(id, { ...dto, attachment: { ...dto.attachment, version: 2 } }).expect(409);
    await patch(id, { ...dto, attachment: { ...dto.attachment, lines: dto.attachment.lines.map(x => ({ id: x.id })) } }).expect(400);
    const other = await draft({ no: dto.no });
    const dup = await patch(id, dto).expect(409);
    expect(dup.body.existingInvoiceId ?? dup.body.error?.existingInvoiceId).toBe(other.id);
    expect(await get(id)).toEqual(old);
    expect((await patch(id, { ...dto, duplicateReason: 'Другой документ поставщика' }).expect(200)).body.status).toBe('issued');
  });

  it('берёт вид из действующего справочника, сохраняет остальные поля и старые разные виды без явной замены', async () => {
    const type = 'Акт и счёт C308';
    await db().collection('dict_values').insertOne({ dict: 'invoiceTypes', name: type, deletedAt: null });
    const first = await draft({}, 2), second = await draft({}, 2);
    for (const sample of [first, second]) {
      await db().collection('supplyrequests').updateOne({ _id: sample.ids[0] }, { $set: { sheetExtra: { invoiceType: 'Старый тип', custom: 'оставить' } } });
      await db().collection('supplyrequests').updateOne({ _id: sample.ids[1] }, { $set: { sheetExtra: null } });
    }
    const lookups = await http().get('/api/supply/lookups').set(auth).expect(200);
    expect(lookups.body.invoiceTypes).toContain(type);
    const original = await get(first.id), other = await get(second.id);
    const typed = (invoiceType: string) => ({ ...first.dto, attachment: { ...first.dto.attachment, invoiceType } });
    await patch(first.id, typed('Вне списка')).expect(400);
    expect(await get(first.id)).toEqual(original);
    const saved = (await patch(first.id, typed(type)).expect(200)).body;
    expect(saved.requests.map((line: { invoiceType: string }) => line.invoiceType)).toEqual([type, type]);
    expect(saved.requests[0].sheetExtra.custom).toBe('оставить');
    expect((await get(first.id)).requests[1].invoiceType).toBe(type);
    expect(await get(second.id)).toEqual(other);
    // Даже с тем же ключом изменённый вид означает другую операцию.
    await patch(first.id, typed('Другой тип')).expect(409);
    const untouched = (await patch(second.id, second.dto).expect(200)).body.requests;
    expect(untouched[0].sheetExtra).toEqual({ invoiceType: 'Старый тип', custom: 'оставить' });
    expect(untouched[1].invoiceType).toBeNull();
  });

  it('привязывает загруженный файл и откатывает суммы и реквизиты при отсутствующем приложении', async () => {
    const { id, dto } = await draft();
    const previous = await get(id);
    const uploaded = new Types.ObjectId();
    const full = { ...dto, fileIds: [String(file), String(uploaded)] };
    await patch(id, full).expect(400);
    expect(await get(id)).toEqual(previous);
    await db().collection('photos').insertOne({ _id: uploaded, originalName: 'Новый счёт.pdf', storageUrl: '/uploads/c308-new.pdf' });
    const got = (await patch(id, full).expect(200)).body;
    expect(got.files.map((entry: { id: string }) => entry.id)).toEqual(full.fileIds);
    expect(got.status).toBe('issued');
  });

  it('показывает привязку у пронумерованного черновика и скрывает при начале поставки за пределами страницы и у роли без денег', async () => {
    const { id, ids, dto } = await draft({ no: 'С номером без даты' });
    const search = 'Доска C308 ' + id;
    await db().collection('supplyrequests').updateMany({ invoiceId: new Types.ObjectId(id) }, { $set: { title: search } });
    const board = async (headers = auth) => (await http().get('/api/supply/requests').set(headers)
      .query({ status: 'ordered', basketOrigins: '1', search, limit: 1, sort: 'num' }).expect(200)).body.items[0];
    const visible = await board();
    expect(visible).toMatchObject({ invoiceId: id, invoiceCanAttach: true });
    const { body: role } = await http().post('/api/roles').set(auth)
      .send({ label: 'C308 просмотр без денег', baseRole: 'manager', appSections: ['requests'], money: false }).expect(201);
    const credentials = { username: 'c308-no-money', password: 'c308-test-account' };
    await http().post('/api/admin/users').set(auth).send({ ...credentials, role: role.name }).expect(201);
    const restricted = authHeader((await http().post('/api/auth/login').send(credentials).expect(200)).body.access);
    expect(await board(restricted)).toMatchObject({ invoiceCanAttach: false });
    const priced = await draft({}, 1);
    await patch(priced.id, { ...priced.dto, attachment: { ...priced.dto.attachment, deliveryAmount: 15 } }).expect(200);
    const hiddenMoney = (await http().get(url + priced.id).set(restricted).expect(200)).body;
    for (const key of ['amount', 'deliveryAmount', 'deliveryAmountRub', 'sourceAmount', 'balanceDue']) expect(hiddenMoney).not.toHaveProperty(key);
    await http().post(url + priced.id + '/payments').set(auth).send({clientUid:randomUUID(), amount:15, date:'2026-10-13'}).expect(200);
    expect(await get(priced.id)).toMatchObject({paymentState:'paid', balanceDue:0, requests:[{lineAmount:0}]});
    await http().patch(url + id).set(restricted).send(dto).expect(403);
    const hidden = ids.find(line => String(line) !== visible.id)!;
    await db().collection('supplyrequests').updateOne({ _id: hidden }, { $set: { receivedQty: 1 } });
    expect(await board()).toMatchObject({ invoiceCanAttach: false });
    await patch(id, dto).expect(409);
    expect((await get(id)).status).toBe('draft');
  });

  it('при начатой приёмке или платеже запрещает операцию целиком', async () => {
    for (const boundary of [{ receiptBoundaryAt: new Date() }, { paymentAccountingVersion: 1, paidAmount: 10 }]) {
      const { id, dto } = await draft(boundary);
      const old = await get(id);
      const res = await patch(id, dto);
      expect([400, 409]).toContain(res.status);
      expect(await get(id)).toEqual(old);
    }
  });
});
