import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import { createTestApp, type TestContext } from '../setup/test-db';
import { SupplyInvoiceService } from '../../src/modules/supply/supply-invoice.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { authHeader, loginAsAdmin, type AuthTokens } from '../setup/admin.fixture';

/** /api/supply/invoices — счета поставщиков: группой, правка с воротами, оплата, удаление. */
describe('Supply invoices', () => {
  let ctx: TestContext | undefined;
  let app: INestApplication;
  let token: AuthTokens;
  let payerId: Types.ObjectId;
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token.access);
  const mk = async (body: object) => (await http().post('/api/supply/requests').set(auth()).send({ unit: 'шт', ...body }).expect(201)).body.id as string;
  const row = (id: string) => db().collection('supplyrequests').findOne({ _id: new Types.ObjectId(id) });

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true }); app = ctx.app; token = await loginAsAdmin(app);
    for (const c of ['supplyrequests', 'supplyinvoices', 'organizations']) await db().collection(c).deleteMany({});
    // Плательщик — наша компания, а не поставщик из той же коллекции организаций.
    payerId = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: payerId, name: 'Наша компания C158 QA', inn: '9900008158', isOurCompany: true, deletedAt: null });
  });
  afterAll(async () => { await ctx?.cleanup(); });

  let a = '', b = '', c = '', invId = '';

  it('строки первички: одновременный повтор, обычный счёт и отсутствие складских и платёжных записей', async () => {
    const supplierId = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: supplierId, name: 'Сервис', inn: '9900008284', type: ['supplier'] });
    const body = {
      documentLine: true, clientUid: 'c284-1', title: 'Настройка оборудования', unit: 'усл', qty: 2,
      priceHint: 350, invoiceNo: '77', invoiceDate: '2026-03-14', supplierId: String(supplierId), payerCompanyId: String(payerId),
    };
    const post = (input: object) => http().post('/api/supply/requests').set(auth()).send(input);
    const counts = () => Promise.all(['materials', 'storageitems', 'stockmovements', 'supplyinvoicepayments', 'photos']
      .map(name => db().collection(name).countDocuments()));
    const before = await counts();
    for (const key of ['clientUid', 'title', 'unit', 'qty', 'priceHint', 'invoiceNo', 'invoiceDate', 'supplierId', 'payerCompanyId']) {
      await post({ ...body, [key]: undefined }).expect(400);
    }
    for (const extra of [{ invoiceDate: '2026-02-31' }, { statusLabel: '💰 Оплачено' }, { photoIds: [] },
      { supplierId: String(payerId) }, { payerCompanyId: String(supplierId) }, { salesOrderId: 'неверный' }]) {
      await post({ ...body, ...extra }).expect(400);
    }
    const [first, repeat] = await Promise.all([post(body).expect(201), post(body).expect(201)]);
    expect(first.body.id).toBe(repeat.body.id);
    await post({ ...body, priceHint: 351 }).expect(409);
    const second = await post({ ...body, clientUid: 'c284-2', title: 'Доставка', priceHint: 50 }).expect(201);
    expect(await row(first.body.id)).toMatchObject({ companyId: payerId, supplierId, qty: 2, unit: 'усл', priceHint: 350, paid: false });
    expect(await row(first.body.id)).not.toHaveProperty('materialId');
    const invoice = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [first.body.id, second.body.id] }).expect(201);
    expect(invoice.body.items).toHaveLength(1);
    expect(invoice.body.items[0]).toMatchObject({ status: 'draft', amount: 400 });
    expect(invoice.body.items[0].requests).toHaveLength(2);
    expect((await post(body).expect(201)).body.id).toBe(first.body.id);
    await db().collection('supplyrequests').updateOne({ _id: new Types.ObjectId(first.body.id) }, { $set: { unit: 'ч' } });
    await post(body).expect(409);
    expect(await counts()).toEqual(before);
    const ordinary = await mk({ title: 'Обычная позиция C284' });
    expect((await row(ordinary))?.materialId).toBeDefined();
  });

  it('группой: делится по поставщику, заявки → заказано; без поставщика — 400', async () => {
    a = await mk({ title: 'Болт', qty: 1, supplierName: 'Крепёж', priceHint: 100 });
    b = await mk({ title: 'Гайка', qty: 1, supplierName: 'Крепёж', priceHint: 300 });
    c = await mk({ title: 'Лист', qty: 1, supplierName: 'Металл', priceHint: 50 });
    const noSup = await mk({ title: 'Без поставщика', qty: 1 });
    await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [a, noSup] }).expect(400);
    const r = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [a, b, c] }).expect(201);
    expect(r.body.items).toHaveLength(2);
    const inv = r.body.items.find((i: { requests: unknown[] }) => i.requests.length === 2);
    invId = inv.id;
    expect(inv).toMatchObject({ status: 'draft', supplierName: 'Крепёж' });
    expect(await row(a)).toMatchObject({ status: 'ordered' });
    await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [a] }).expect(400); // уже в счёте
  });

  it('ворота «выставлен»; сумма считается по строкам, № и дата копируются; общая сумма цены не делит', async () => {
    await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ no: '17', issue: true }).expect(400);
    // amount — производная: не совпал с суммой строк (100 + 300) → 400
    await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ no: '17', date: '2026-10-20', amount: 500, issue: true }).expect(400);
    const r = await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ no: '17', date: '2026-10-20', amount: 400, payerCompanyId: String(payerId), issue: true }).expect(200);
    expect(r.body).toMatchObject({ status: 'issued', amount: 400 });
    expect(await row(a)).toMatchObject({ invoiceNo: '17', priceHint: 100 });
    expect(await row(b)).toMatchObject({ invoiceNo: '17', priceHint: 300 });
    // общая сумма не перераспределяет цены строк — только 400
    await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ amount: 500 }).expect(400);
    expect(await row(a)).toMatchObject({ priceHint: 100 });
    expect(await row(b)).toMatchObject({ priceHint: 300 });
  });

  it('цена позиции: обратный пересчёт из суммы строки, номер строки — заявка счёта', async () => {
    const inv = (await http().get(`/api/supply/invoices/${invId}`).set(auth()).expect(200)).body;
    const line = inv.requests.find((x: { id: string }) => x.id === a);
    const r = await http().patch(`/api/supply/invoices/${invId}/lines/${line.id}`).set(auth()).send({ lineAmount: 150 }).expect(200);
    expect(r.body).toMatchObject({ amount: 450, line: { qty: 1, lineAmount: 150, unitPrice: 150 } });
    // вернуть как было, чтобы следующие проверки считали 400
    await http().patch(`/api/supply/invoices/${invId}/lines/${line.id}`).set(auth()).send({ unitPrice: 100 }).expect(200);
    expect(await row(a)).toMatchObject({ priceHint: 100 });
  });

  it('оплата: обычная финансовая правка закрыта, явная правка администратора сохраняется; № можно', async () => {
    const r = await http().post(`/api/supply/invoices/${invId}/pay`).set(auth()).expect(200);
    expect(r.body.status).toBe('paid');
    expect(await row(a)).toMatchObject({ paid: true });
    await http().delete(`/api/supply/invoices/${invId}`).set(auth()).expect(400);
    // C158 ledger фиксирует финансовую базу; правка администратора с причиной идёт отдельным явным действием.
    await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ amount: 400 }).expect(409);
    await http().patch(`/api/supply/invoices/${invId}/lines/${a}`).set(auth()).send({ unitPrice: 101, reason: 'Проверка оплаченной суммы' }).expect(200);
    expect(await row(a)).toMatchObject({ priceHint: 101 });
    await http().patch(`/api/supply/invoices/${invId}/lines/${a}`).set(auth()).send({ unitPrice: 100, reason: 'Возврат тестовой суммы' }).expect(200);
    // Приёмка одной строки фиксирует финансовые поля всего счёта, включая другую строку.
    await http().post(`/api/supply/invoices/${invId}/receive`).set(auth()).send({ requestIds: [a] }).expect(200);
    await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ amount: 400 }).expect(409); // C158: ledger freeze сохраняет409 и после приёмки
    // решение 2026-11-06: цену после приёмки исправляет администратор (журнал admin.override); менеджеру — 400 (юнит-тесты)
    await http().patch(`/api/supply/invoices/${invId}/lines/${b}`).set(auth()).send({ unitPrice: 1, reason: 'Сверка после приёмки' }).expect(200);
    await http().patch(`/api/supply/invoices/${invId}/lines/${b}`).set(auth()).send({ unitPrice: 100, reason: 'Возврат тестовой суммы' }).expect(200);
    // метаданные — можно, с аудитом; № доезжает до строк
    await http().patch(`/api/supply/invoices/${invId}`).set(auth()).send({ no: '18' }).expect(200);
    expect(await row(a)).toMatchObject({ invoiceNo: '18', priceHint: 100 });
  });

  it('выставленный, но ещё не оплаченный счёт можно оплатить после первой приёмки', async () => {
    const line = await row(c);
    const receivedFirstInvoiceId = String(line!.invoiceId);
    await http().patch(`/api/supply/invoices/${receivedFirstInvoiceId}`).set(auth())
      .send({ no: '55', date: '2026-10-21', amount: 50, payerCompanyId: String(payerId), issue: true }).expect(200);
    await http().post(`/api/supply/invoices/${receivedFirstInvoiceId}/receive`).set(auth())
      .send({ requestIds: [c] }).expect(200);
    const unpaid = (await http().get(`/api/supply/invoices/${receivedFirstInvoiceId}`).set(auth()).expect(200)).body;
    expect(unpaid).toMatchObject({ status: 'issued', paymentState: 'unpaid', paidAmount: 0, balanceDue: 50 });
    expect(await row(c)).toMatchObject({ status: 'received', paid: false });
    const calendar = () => http().get('/api/finance/cashflow').set(auth())
      .query({ from: '2026-10-21', to: '2026-10-21', org: String(payerId) }).expect(200);
    const pending = (await calendar()).body;
    expect(pending.pending.invoices.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: c, amount: 50 })]));
    expect(pending.days.flatMap((day: { ops: Array<{ id: string }> }) => day.ops).map((op: { id: string }) => op.id)).not.toContain(c);
    const paid = await http().post(`/api/supply/invoices/${receivedFirstInvoiceId}/pay`).set(auth()).expect(200);
    expect(paid.body.status).toBe('paid');
    expect(await row(c)).toMatchObject({ status: 'received', paid: true });
    expect((await calendar()).body.pending.invoices.items.map((op: { id: string }) => op.id)).not.toContain(c);
  });

  it('полученный на объект черновик можно выставить и оплатить двумя датами с сохранением склада', async () => {
    const lineId = await mk({ title: 'Монтаж на площадке', qty: 1, priceHint: 38500, supplierName: 'Крепёж' });
    const invoice = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201);
    const path = '/api/supply/invoices/' + invoice.body.items[0].id;
    const patch = (body: object) => http().patch(path).set(auth()).send(body);
    const pay = (clientUid: string, date: string) => http().post(path + '/payments').set(auth()).send({ clientUid, date, amount: 19250 });
    const stocks = () => Promise.all(['storageitems', 'stockmovements'].map(name => db().collection(name).find().sort({ _id: 1 }).toArray()));
    const stockBefore = await stocks();
    await patch({ no: 'QA-7', date: '2026-07-31', payerCompanyId: String(payerId) }).expect(200);
    const receipt = { requestIds: [lineId], directCostCenter: 'smr', directCostObject: 'Учебная площадка' };
    const accepted = await http().post(path + '/receive').set(auth()).send(receipt).expect(200);
    expect(accepted.body.receivedCount).toBe(1);
    expect((await http().get(path).set(auth()).expect(200)).body).toMatchObject({ status: 'draft', amount: 38500 });
    const received = { status: 'received', receivedTo: 'direct', receivedQty: 1, costCenter: 'smr', costObject: 'Учебная площадка', qty: 1, priceHint: 38500 };
    expect(await row(lineId)).toMatchObject(received);
    await patch({ issue: true, amount: 1 }).expect(400);
    expect((await http().get(path).set(auth()).expect(200)).body).toMatchObject({ status: 'draft', amount: 38500 });
    expect((await patch({ issue: true }).expect(200)).body).toMatchObject({ status: 'issued', amount: 38500 });
    expect((await patch({ issue: true }).expect(200)).body).toMatchObject({ status: 'issued', amount: 38500 });
    expect((await pay('qa-advance', '2026-07-31').expect(200)).body).toMatchObject({ paymentState: 'partial', paidAmount: 19250, balanceDue: 19250 });
    expect(await row(lineId)).toMatchObject(received);
    expect((await pay('qa-final', '2026-08-12').expect(200)).body).toMatchObject({ status: 'paid', paidAmount: 38500, balanceDue: 0 });
    await pay('qa-final', '2026-08-12').expect(200);
    const facts = await db().collection('supplyinvoicepayments').find({ invoiceId: new Types.ObjectId(invoice.body.items[0].id) }).sort({ date: 1 }).toArray();
    expect(facts.map(f => [new Date(f.date).toISOString().slice(0, 10), f.amount])).toEqual([['2026-07-31', 19250], ['2026-08-12', 19250]]);
    expect(await row(lineId)).toMatchObject({ ...received, paid: true });
    expect((await http().post(path + '/receive').set(auth()).send(receipt).expect(200)).body.receivedCount).toBe(0);
    expect(await stocks()).toEqual(stockBefore);
  });

  it('C297: смена поставщика оплаченного legacy-счёта требует причины и обновляет обе заявки', async () => {
    const first = await mk({ title: 'C297 Болт', qty: 1, supplierName: 'Крепёж', priceHint: 20 });
    const second = await mk({ title: 'C297 Гайка', qty: 1, supplierName: 'Крепёж', priceHint: 30 });
    const made = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [first, second] }).expect(201);
    const invoice = made.body.items[0];
    const oldSupplier = String((await row(first))?.supplierId);
    const nextSupplier = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: nextSupplier, name: 'C297 Новый поставщик', type: ['supplier'], deletedAt: null });
    await db().collection('supplyinvoices').updateOne({ _id: new Types.ObjectId(invoice.id) }, { $set: { status: 'paid' } });
    const url = `/api/supply/invoices/${invoice.id}`;
    await http().patch(url).set(auth()).send({ supplierId: String(nextSupplier) }).expect(400);
    expect(String((await row(first))?.supplierId)).toBe(oldSupplier);
    const updated = await http().patch(url).set(auth()).send({ supplierId: String(nextSupplier), reason: 'Исправлен контрагент в счёте' }).expect(200);
    expect(updated.body).toMatchObject({ supplierId: String(nextSupplier), supplierName: 'C297 Новый поставщик', status: 'paid', amount: 50 });
    for (const id of [first, second]) {
      expect(await row(id)).toMatchObject({ supplierId: nextSupplier, supplierName: 'C297 Новый поставщик' });
      expect((await http().get(`/api/supply/requests/${id}`).set(auth()).expect(200)).body.supplierName).toBe('C297 Новый поставщик');
    }
    const reread = await http().get(url).set(auth()).expect(200);
    expect(reread.body.requests).toHaveLength(2);
    expect(reread.body.supplierId).toBe(String(nextSupplier));
    await db().collection('supplyinvoices').updateOne({ _id: new Types.ObjectId(invoice.id) }, { $set: { paymentAccountingVersion: 1, paidAmount: 50 } });
    await http().patch(url).set(auth()).send({ supplierId: oldSupplier, reason: 'Попытка смены после платежа' }).expect(409);
    expect((await row(first))?.supplierId).toEqual(nextSupplier);
  });

  async function supplierCase(suffix: string) {
    const lineId = await mk({ title: `C297 ${suffix}`, qty: 2, priceHint: 200, supplierName: 'Крепёж' });
    const old = (await row(lineId))!.supplierId;
    const next = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: next, name: `C297 ${suffix}`, inn: String(next), type: ['supplier'] });
    const made = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201);
    const id = made.body.items[0].id as string;
    const url = `/api/supply/invoices/${id}`;
    const no = `C297-${suffix}`;
    await http().patch(url).set(auth()).send({ no, date: '2026-10-22', payerCompanyId: String(payerId), issue: true }).expect(200);
    const invoice = () => db().collection('supplyinvoices').findOne({ _id: new Types.ObjectId(id) });
    const audit = () => db().collection('auditlogs').countDocuments({ entityId: new Types.ObjectId(id), action: 'supply.invoice.supplier_corrected' });
    const snapshot = () => Promise.all([invoice(), row(lineId), audit()]);
    const change = (extra = {}) => http().patch(url).set(auth()).send({ supplierId: String(next), reason: 'Исправлена первичка', ...extra });
    return { id, url, no, lineId, old, next, invoice, snapshot, change };
  }

  it('C297: ошибка записи аудита откатывает поставщика в счёте и заявке', async () => {
    const f = await supplierCase('audit');
    await db().collection('supplyinvoices').updateOne({ _id: new Types.ObjectId(f.id) }, { $set: { status: 'paid' } });
    const before = await f.snapshot();
    const audit = app.get(AuditService);
    const log = audit.log.bind(audit);
    const spy = jest.spyOn(audit, 'log').mockImplementation(async (entry, session) => {
      if (entry.action === 'supply.invoice.supplier_corrected') throw new Error('C297 журнал недоступен');
      return log(entry, session);
    });
    try { await f.change().expect(500); } finally { spy.mockRestore(); }
    expect(await f.snapshot()).toEqual(before);
  });

  it('C297: дубль номера блокирует смену даже с причиной отдельного счёта', async () => {
    const f = await supplierCase('duplicate');
    const line = await mk({ title: 'C297 дублирующий счёт', qty: 1, priceHint: 20, supplierName: 'C297 duplicate' });
    const made = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [line] }).expect(201);
    await http().patch(`/api/supply/invoices/${made.body.items[0].id}`).set(auth()).send({ no: f.no }).expect(200);
    const before = await f.snapshot();
    const result = await f.change({ duplicateReason: 'Осознанно отдельный счёт' }).expect(409);
    expect(result.body).toMatchObject({ code: 'INVOICE_NUMBER_EXISTS' });
    expect(await f.snapshot()).toEqual(before);
  });

  it.each(['payment', 'undated', 'receipt'] as const)('C297: %s закрывает смену поставщика, в том числе после параллельного preflight', async (kind) => {
    const f = await supplierCase(kind);
    const service = app.get(SupplyInvoiceService) as unknown as { lockReason(inv: Record<string, unknown>): Promise<string | null> };
    const lockReason = service.lockReason.bind(service);
    let resume!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const preflight = new Promise<void>(resolve => { entered = resolve; });
    const spy = jest.spyOn(service, 'lockReason').mockImplementation(async (invoice) => {
      const result = await lockReason(invoice);
      if (String(invoice._id) === f.id && !result) { entered(); await gate; }
      return result;
    });
    const pending = f.change().then(response => response);
    try {
      await Promise.race([preflight, pending.then(() => { throw new Error('PATCH не дошёл до предтранзакционной проверки'); })]);
      if (kind === 'payment') await http().post(`${f.url}/payments`).set(auth()).send({ clientUid: 'c297-payment', date: '2026-10-22', amount: 200 }).expect(200);
      if (kind === 'receipt') await http().post(`${f.url}/receive`).set(auth()).send({ requestIds: [f.lineId], directCostCenter: 'smr', directCostObject: 'Учебная площадка' }).expect(200);
      if (kind === 'undated') await http().post(`${f.url}/undated-payment`).set(auth()).send({ clientUid: 'c297-undated', version: (await f.invoice())!.version, reason: 'Учебное подтверждение без даты' }).expect(200);
      const before = await f.snapshot();
      resume();
      expect((await pending).status).toBe(409);
      await f.change().expect(kind === 'receipt' ? 400 : 409);
      expect(await f.snapshot()).toEqual(before);
    } finally { resume(); spy.mockRestore(); await pending; }
  });

  it('C302: не меняет поставщика, пока у частично принятой строки остался товар к приёмке', async () => {
    const old = new Types.ObjectId(), next = new Types.ObjectId();
    await db().collection('organizations').insertMany([
      { _id: old, name: 'Поставщик частичного прихода', inn: '9900009483' }, { _id: next, name: 'Другой поставщик', inn: '9900009484' },
    ]);
    const lineId = await mk({ title: 'Частичный приход для C302', qty: 2, supplierId: String(old), priceHint: 200 });
    const created = (await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201)).body.items[0];
    const path = `/api/supply/invoices/${created.id}`;
    await http().patch(path).set(auth()).send({ no: 'C302-PARTIAL', date: '2026-10-22', payerCompanyId: String(payerId), issue: true }).expect(200);
    await http().post(`/api/supply/requests/${lineId}/receive`).set(auth()).send({ qty: 1, partial: true }).expect(200);
    const before = (await http().get(path).set(auth()).expect(200)).body;
    const beforeLine = await row(lineId);
    // При частичной приёмке qty хранит оставшееся количество, не исходное.
    expect(beforeLine).toMatchObject({ receivedQty: 1, qty: 1 });
    expect(beforeLine?.status).not.toBe('received');
    const correct = (version: number) => http().post(`${path}/correct-supplier`).set(auth()).send({
      version, supplierId: String(next), confirmed: true, reason: 'Ошибка выбора поставщика',
    });
    const blocked = await correct(before.version).expect(409);
    expect(blocked.body.code).toBe('INVOICE_SUPPLIER_CORRECTION_PARTIAL_RECEIPT');
    expect(await row(lineId)).toEqual(beforeLine);
    expect((await http().get(path).set(auth()).expect(200)).body).toMatchObject({ supplierId: String(old), version: before.version });
    const completed = (await http().post(`${path}/receive`).set(auth()).send({ requestIds: [lineId] }).expect(200)).body;
    await correct(completed.version).expect(200);
    expect(await row(lineId)).toMatchObject({ supplierId: next, receiptSupplier: { supplierId: old }, status: 'received' });
  });

  it('исправляет поставщика принятого неоплаченного счёта, не переписывая историю склада', async () => {
    const old = new Types.ObjectId(), next = new Types.ObjectId();
    await db().collection('organizations').insertMany([
      { _id: old, name: 'Старый поставщик', inn: '9900009481' }, { _id: next, name: 'Новый поставщик', inn: '9900009482' },
    ]);
    const lineId = await mk({ title: 'Позиция для исправления поставщика', qty: 2, supplierId: String(old), priceHint: 200 });
    const created = (await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201)).body.items[0];
    const path = `/api/supply/invoices/${created.id}`;
    const endpoint = `${path}/correct-supplier`;
    const correct = (version: number) => http().post(endpoint).set(auth()).send({ version, supplierId: String(next), confirmed: true, reason: 'Ошибка выбора поставщика' });
    await correct(created.version).expect(409);
    await http().patch(path).set(auth()).send({ no: 'SUPPLIER-001', date: '2026-10-22', payerCompanyId: String(payerId), issue: true }).expect(200);
    const received = (await http().post(`${path}/receive`).set(auth()).send({ requestIds: [lineId] }).expect(200)).body;
    await http().patch(path).set(auth()).send({ supplierId: String(next), reason: 'Ошибка выбора поставщика' }).expect(400);
    const beforeLine = (await row(lineId))!;
    const stock = () => Promise.all(['stockmovements', 'storageitems', 'materialprices'].map(name => db().collection(name).find().sort({ _id: 1 }).toArray()));
    const historic = await stock();
    expect(historic[0]).toContainEqual(expect.objectContaining({ documentRef: `SupplyRequest:${lineId}` }));
    const stockSummary = async () => (await http().get(`/api/materials/${beforeLine.materialId}/summary`).set(auth()).expect(200)).body;
    const beforeSummary = await stockSummary();
    expect(beforeSummary.prices).toContainEqual(expect.objectContaining({ supplierName: 'Старый поставщик' }));
    const id = new Types.ObjectId(created.id), invoice = db().collection('supplyinvoices');
    const service = app.get(SupplyInvoiceService);
    await expect(service.correctSupplier(created.id, { version: received.version, supplierId: String(next), confirmed: true, reason: 'Ошибка выбора поставщика' }, { role: 'admin' }, { zones: [], categoryIds: [], noCategory: false })).rejects.toMatchObject({ status: 403 });
    const conflict = await invoice.insertOne({ supplierId: next, no: ' supplier-001 ', deletedAt: new Date() });
    await correct(received.version).expect(409);
    await invoice.deleteOne({ _id: conflict.insertedId });
    await invoice.updateOne({ _id: id }, { $set: { undatedPaymentEvidence: { state: 'pending' } } });
    await correct(received.version).expect(409);
    await invoice.updateOne({ _id: id }, { $unset: { undatedPaymentEvidence: '' }, $set: { reconciliationRequired: true } });
    await correct(received.version).expect(409);
    await invoice.updateOne({ _id: id }, { $unset: { reconciliationRequired: '' } });
    const audit = jest.spyOn(app.get(AuditService), 'log').mockRejectedValueOnce(new Error('Ошибка журнала'));
    try { await correct(received.version).expect(500); } finally { audit.mockRestore(); }
    expect(await row(lineId)).toEqual(beforeLine);
    expect(await invoice.findOne({ _id: id })).toMatchObject({ supplierId: old, version: received.version });
    const results = await Promise.all([correct(received.version), correct(received.version)]);
    expect(results.map(x => x.status).sort()).toEqual([200, 409]);
    expect(results.find(x => x.status === 200)?.body).toMatchObject({ supplierId: String(next), status: 'issued', amount: 200, paidAmount: 0 });
    const correctedLine = await row(lineId);
    expect(correctedLine).toMatchObject({ supplierId: next, status: 'received', paid: false, priceHint: 200 });
    expect(correctedLine?.receivedAt).toEqual(beforeLine.receivedAt);
    expect(correctedLine?.receivedQty).toEqual(beforeLine.receivedQty);
    expect(await stock()).toEqual(historic);
    expect((await stockSummary()).prices).toEqual(beforeSummary.prices);
  });

  it('C068-8: правка заявки со счётом аудирует непосредственно предыдущее значение при параллельной правке счёта', async () => {
    const lineId = await mk({ title: 'Строка для истории', qty: 1, supplierName: 'Крепёж', priceHint: 100 });
    const created = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201);
    const id = created.body.items[0].id as string;
    await http().patch(`/api/supply/invoices/${id}`).set(auth())
      .send({ no: 'C068-8', date: '2026-10-22', payerCompanyId: String(payerId), issue: true }).expect(200);
    await http().post(`/api/supply/invoices/${id}/receive`).set(auth()).send({ requestIds: [lineId] }).expect(200);

    const invoices = app.get(SupplyInvoiceService);
    const updateLine = invoices.updateLine.bind(invoices);
    let resume!: () => void, entered!: () => void;
    const wait = new Promise<void>(resolve => { resume = resolve; });
    const atEdit = new Promise<void>(resolve => { entered = resolve; });
    const spy = jest.spyOn(invoices, 'updateLine').mockImplementation(async (...args) => {
      if (args[0] === id && args[2].lineAmount === 150) { entered(); await wait; }
      return updateLine(...args);
    });
    const delegated = http().patch(`/api/supply/requests/${lineId}`).set(auth())
      .send({ priceHint: 150, reason: 'Вторая правка' }).then(response => response);
    try {
      await atEdit;
      await http().patch(`/api/supply/invoices/${id}/lines/${lineId}`).set(auth()).send({ lineAmount: 120, reason: 'Первая правка' }).expect(200);
    } finally { resume(); spy.mockRestore(); }
    expect((await delegated).status).toBe(200);
    const logs = (await http().get('/api/audit-logs').set(auth()).query({ entityId: lineId, action: 'admin.override' }).expect(200)).body.items;
    expect(logs).toHaveLength(2);
    expect(logs.find((log: { details: { meta: { reason: string } } }) => log.details.meta.reason === 'Вторая правка'))
      .toMatchObject({ details: { before: { priceHint: 120, qty: 1 }, after: { priceHint: 150, qty: 1 } } });
  });

  it.each(['line edit', 'addRequests'])('T24: %s после preflight блокируется первой приёмкой', async (operation) => {
    const lineId = await mk({ title: 'T24 controlled race', qty: 2, supplierName: 'Крепёж', priceHint: 75 });
    const addedId = operation === 'addRequests' ? await mk({ title: 'T24 добавляемая строка', qty: 1, supplierName: 'Крепёж', priceHint: 15 }) : null;
    const made = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201);
    const id = made.body.items[0].id as string;
    await http().patch(`/api/supply/invoices/${id}`).set(auth()).send({ no: operation === 'addRequests' ? 'T24-ADD' : 'T24-LINE', date: '2026-10-22', amount: 75, payerCompanyId: String(payerId), issue: true }).expect(200);
    // C158: оплаченный ledger уже frozen до preflight. Гонку первой приёмки проверяем на issued/unpaid.

    const invoices = app.get(SupplyInvoiceService) as unknown as { lockReason(inv: Record<string, unknown>): Promise<string | null> };
    const original = invoices.lockReason.bind(invoices);
    let release!: () => void;
    let passedPreflight!: () => void;
    const transactionGate = new Promise<void>((resolve) => { release = resolve; });
    const preflightPassed = new Promise<void>((resolve) => { passedPreflight = resolve; });
    let held = false;
    const spy = jest.spyOn(invoices, 'lockReason').mockImplementation(async (invoice) => {
      const result = await original(invoice);
      if (result === null && !held) { held = true; passedPreflight(); await transactionGate; }
      return result;
    });
    try {
      const patch = operation === 'line edit'
        ? http().patch(`/api/supply/invoices/${id}/lines/${lineId}`).set(auth()).send({ lineAmount: 90, reason: 'Контролируемая race-проверка' }).then((response) => response)
        : http().post(`/api/supply/invoices/${id}/requests`).set(auth()).send({ requestIds: [addedId], reason: 'Контролируемая race-проверка' }).then((response) => response);
      await preflightPassed;
      await http().post(`/api/supply/requests/${lineId}/receive`).set(auth()).send({ qty: 1, partial: true }).expect(200);
      const boundary = await db().collection('supplyinvoices').findOne({ _id: new Types.ObjectId(id) });
      expect(boundary?.receiptBoundaryAt).toBeInstanceOf(Date);
      release();
      const response = await patch;
      expect(response.status).toBe(400);
      expect(await row(lineId)).toMatchObject({ priceHint: 75, qty: 1, receivedQty: 1 });
      if (addedId) expect((await row(addedId))?.invoiceId).toBeUndefined();
      expect((await db().collection('supplyinvoices').findOne({ _id: new Types.ObjectId(id) }))?.amount).toBe(75);
    } finally { release(); spy.mockRestore(); }
  });

  it('реквизиты строки счёта через PATCH заявки — 400 сразу, строка не меняется (решение 2026-11-06)', async () => {
    const lineId = await mk({ title: 'T24 legacy PATCH', qty: 2, supplierName: 'Крепёж', priceHint: 75 });
    await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [lineId] }).expect(201);
    const originalSupplier = await db().collection('organizations').findOne({ name: 'Крепёж' });
    await http().patch(`/api/supply/requests/${lineId}`).set(auth()).send({ supplierName: 'Другой поставщик' }).expect(400);
    expect(await row(lineId)).toMatchObject({ qty: 2, supplierId: originalSupplier!._id });
  });

  it('удаление неоплаченного: заявки отвязаны и вернулись в «В заказ»', async () => {
    const unpaidLine = await mk({ title: 'Неоплаченная позиция для удаления', qty: 1, supplierName: 'Крепёж', priceHint: 50 });
    const made = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [unpaidLine] }).expect(201);
    const id = made.body.items[0].id as string;
    await http().patch(`/api/supply/invoices/${id}`).set(auth()).send({ no: '5', date: '2026-10-21', amount: 50 }).expect(200);
    await http().delete(`/api/supply/invoices/${id}`).set(auth()).expect(200);
    const after = await row(unpaidLine);
    expect(after).toMatchObject({ status: 'requested' });
    expect(after!.invoiceId).toBeUndefined();
    await http().get(`/api/supply/invoices/${id}`).set(auth()).expect(404);
  });
});

/** История цен материала: запись при «выставлен»/«оплачен», без дублей (e2e нужен Mongo rs0 — дома не запускался). */
describe('Material prices', () => {
  let ctx: TestContext | undefined;
  let app: INestApplication;
  let token: AuthTokens;
  let payerId: Types.ObjectId;
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token.access);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; token = await loginAsAdmin(app);
    for (const c of ['supplyrequests', 'supplyinvoices', 'organizations', 'materials', 'materialprices']) await db().collection(c).deleteMany({});
    payerId = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: payerId, name: 'Наша компания цен QA', inn: '9900005158', isOurCompany: true, deletedAt: null });
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('выставлен → строка цены (1200 с НДС / 10 шт = 100 без НДС), оплата — вторая; повтор без дублей; price-default', async () => {
    const mat = await db().collection('materials').insertOne({ name: 'Лист', article: 'L-1', unit: 'шт', createdAt: new Date() });
    const mid = String(mat.insertedId);
    const rid = (await http().post('/api/supply/requests').set(auth()).send({ title: 'Лист', qty: 10, unit: 'шт', supplierName: 'Металл', materialId: mid, priceHint: 1 }).expect(201)).body.id as string;
    const inv = (await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [rid] }).expect(201)).body.items[0].id as string;
    // цена — за единицу: 10 шт × 120 = 1200 в сумме строки; счёт считает сумму сам
    await http().patch(`/api/supply/invoices/${inv}/lines/${rid}`).set(auth()).send({ unitPrice: 120 }).expect(200);
    await http().patch(`/api/supply/invoices/${inv}`).set(auth()).send({ no: '1', date: '2026-10-20', payerCompanyId: String(payerId), issue: true }).expect(200);
    await http().patch(`/api/supply/invoices/${inv}`).set(auth()).send({ amount: 1200 }).expect(200); // повторная правка — не дубль
    let h = (await http().get(`/api/materials/${mid}/prices`).set(auth()).expect(200)).body;
    expect(h.total).toBe(2); // ручная цена черновика + цена выставленного счёта
    expect(h.items.map((p: { source: string }) => p.source).sort()).toEqual(['invoice_issued', 'manual']);
    expect(h.items[0]).toMatchObject({ price: 100, priceWithVat: 120, vatRate: 20, supplierName: 'Металл' });
    await http().patch(`/api/supply/invoices/${inv}`).set(auth()).send({ payerCompanyId: String(payerId) }).expect(200);
    await http().post(`/api/supply/invoices/${inv}/pay`).set(auth()).expect(200);
    h = (await http().get(`/api/materials/${mid}/prices`).set(auth()).expect(200)).body;
    expect(h.total).toBe(3);
    expect(h.items.map((p: { source: string }) => p.source).sort()).toEqual(['invoice_issued', 'invoice_paid', 'manual']);
    const d = (await http().get(`/api/materials/${mid}/price-default`).set(auth()).expect(200)).body;
    expect(d).toMatchObject({ price: 100, supplierName: 'Металл' });
  });
});
