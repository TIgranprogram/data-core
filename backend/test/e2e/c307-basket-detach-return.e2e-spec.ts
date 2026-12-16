import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { AuditService } from '../../src/modules/audit/audit.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const baskets = '/api/supply/baskets';
const requests = '/api/supply/requests';
const invoices = '/api/supply/invoices';
const oid = (id: string) => new Types.ObjectId(id);
const amounts = [5750, 4000, 8000, 2000, 11000, 5000];
type Auth = ReturnType<typeof authHeader>;
type Confirmation = { id: string; version: number };
type SourceLine = { id: string; num: number };

describe('C307-D9A910: возврат партии с номерным черновиком счёта', () => {
  let ctx: TestContext | undefined;
  let admin: Auth;
  let manager: Auth;
  let observer: Auth;
  let supplier: string;
  let payer: string;
  let material: string;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  const get = async (path: string, auth = admin) => (await http().get(path).set(auth).expect(200)).body;
  const patch = async (path: string, body: object) => (await http().patch(path).set(admin).send(body).expect(200)).body;
  const back = (basketId: string, operationId: string, detachInvoice?: Confirmation, auth = admin) =>
    http().post(`${baskets}/${basketId}/return-order`).set(auth)
      .send({ operationId, ...(detachInvoice ? { detachInvoice } : {}) });
  const line = async (title: string, index: number, amount: number): Promise<SourceLine> =>
    (await http().post(requests).set(admin).send({ title: `${title} · ${index}`, materialId: material,
      supplierId: supplier, qty: index + 2, unit: 'шт', priceHint: amount }).expect(201)).body;
  const order = async (basketId: string, revision: number, requestIds: string[]) =>
    (await http().post(`${baskets}/${basketId}/order`).set(admin).send({
      operationId: randomUUID(), selection: 'all', revision, items: [], requestIds,
    }).expect(200)).body;

  async function prepare(tag: string, files = false) {
    const name = 'Учебная партия D9A910 ' + tag;
    const no = 'СЧ-D9A910-' + tag;
    const rows = [];
    for (const [index, amount] of amounts.entries()) rows.push(await line(name, index + 1, amount));
    const ids = rows.map(row => row.id);
    const created = (await http().post(baskets).set(admin).send({ name, rows: [] }).expect(201)).body;
    const basketId = String(created.id);
    await http().post(baskets + '/request-move').set(admin)
      .send({ target: { id: basketId, revision: created.revision }, requestIds: ids }).expect(200);
    const linked = await get(baskets + '/' + basketId);
    const result = await order(basketId, linked.revision, ids);
    expect(result.invoiceIds).toHaveLength(1);
    expect([...result.requestIds].sort()).toEqual([...ids].sort());
    const invoiceId = String(result.invoiceIds[0]);
    const path = invoices + '/' + invoiceId;
    const operationId = String(result.operationId);
    const file = files ? (await db().collection('photos').insertOne({
      entityType: 'SupplyInvoice', entityId: oid(invoiceId), deletedAt: null, storageUrl: '/uploads/test-c307-detach.pdf',
      originalFilename: 'Учебное вложение D9A910.pdf', mimeType: 'application/pdf',
    })).insertedId : undefined;
    await patch(path, { no, ...(file ? { fileIds: [String(file)], date: '2026-10-19', note: 'Учебные реквизиты D9A910' } : {}) });
    const invoice = await get(path);
    expect(invoice).toMatchObject({ id: invoiceId, status: 'draft', no, amount: 35750, supplierId: supplier });
    return { name, no, rows, ids, basketId, path, operationId, invoiceId, file, confirmation: { id: invoiceId, version: Number(invoice.version) } };
  }

  function board(fixture: Awaited<ReturnType<typeof prepare>>, auth = admin) {
    return http().get(requests).set(auth).query({ status: 'ordered', basketOrigins: 1, search: fixture.name }).expect(200);
  }

  async function snapshot(fixture: Awaited<ReturnType<typeof prepare>>, extraIds: string[] = []) {
    const basketId = oid(fixture.basketId), invoiceId = oid(fixture.invoiceId);
    const ids = [...fixture.ids, ...extraIds].map(oid);
    return Promise.all([
      db().collection('supplybaskets').findOne({ _id: basketId }),
      db().collection('supplyinvoices').findOne({ _id: invoiceId }),
      db().collection('supplyrequests').find({ _id: { $in: ids } }).sort({ _id: 1 }).toArray(),
      db().collection('supplybasketlinks').find({ _id: { $in: ids } }).sort({ _id: 1 }).toArray(),
      db().collection('supplyinvoicepayments').find({ invoiceId }).sort({ _id: 1 }).toArray(),
      db().collection('stockmovements').find({ documentRef: { $in: ids.map(id => 'SupplyRequest:' + id) } }).sort({ _id: 1 }).toArray(),
      db().collection('auditlogs').find({
        $or: [{ action: 'supply.invoice.deleted', entityId: invoiceId }, { action: 'supply.basket.order.returned', entityId: basketId }],
      }).sort({ _id: 1 }).toArray(),
    ] as const);
  }

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const companies = await db().collection('organizations').insertMany([
      { name: 'Учебный поставщик D9A910', inn: '9900910001' },
      { name: 'Учебный плательщик D9A910', inn: '9900910002', isOurCompany: true },
    ]);
    supplier = String(companies.insertedIds[0]);
    payer = String(companies.insertedIds[1]);
    material = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Крепёж D9A910', unit: 'шт', categoryName: 'Крепёж D9A910' }).expect(201)).body.id;
    const role = async (baseRole: 'manager' | 'user') => {
      const username = 'd9a910-' + baseRole;
      const { body } = await http().post('/api/roles').set(admin)
        .send({ label: username, appSections: ['requests'], baseRole, requestCartCreate: true }).expect(201);
      const password = 'c307-e2e-only';
      await http().post('/api/admin/users').set(admin).send({ username, password, role: body.name }).expect(201);
      return authHeader((await http().post('/api/auth/login').send({ username, password }).expect(200)).body.access);
    };
    manager = await role('manager');
    observer = await role('user');
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('подтверждает сумму и версию, мягко удаляет один счёт и возвращает те же шесть заявок ровно один раз', async () => {
    const f = await prepare('основная', true);
    const stockBefore = await get('/api/stock/items/' + material);
    const shown = (await board(f, manager)).body;
    const descriptor = { invoiceId: f.invoiceId, version: f.confirmation.version, no: f.no, amount: 35750 };
    expect(shown.total).toBe(6);
    expect(shown.items.map((row: { id: string }) => row.id).sort()).toEqual([...f.ids].sort());
    for (const row of shown.items) expect(row.basketOrder).toMatchObject({
      id: f.basketId, operationId: f.operationId, requestCount: 6, canReturn: false, returnWithDetach: descriptor,
    });
    const readOnly = (await board(f, observer)).body;
    expect(readOnly.total).toBe(6);
    for (const row of readOnly.items) {
      expect(row.basketOrder.canReturn).toBe(false);
      expect(row.basketOrder).not.toHaveProperty('returnWithDetach');
    }

    const before = await snapshot(f);
    await back(f.basketId, f.operationId, undefined, manager).expect(409);
    await back(f.basketId, f.operationId, f.confirmation, observer).expect(403);
    expect(await snapshot(f)).toEqual(before);
    const responses = await Promise.all([1, 2].map(() => back(f.basketId, f.operationId, f.confirmation, manager).expect(200)));
    const result = responses[0].body;
    expect(result.operationId).toBe(f.operationId);
    expect(result.basketId).not.toBe(f.basketId);
    expect([...result.requestIds].sort()).toEqual([...f.ids].sort());
    expect(responses[1].body).toEqual(result);
    await back(f.basketId, f.operationId, undefined, manager).expect(409);
    await back(f.basketId, f.operationId, { ...f.confirmation, version: f.confirmation.version + 1 }, manager).expect(409);
    const [basket, removed, afterRows, links, payments, movements, audit] = await snapshot(f);
    expect(basket).toMatchObject({ state: 'submitted', rows: [], returnReceipts: [{ operationId: f.operationId, destinationId: result.basketId }] });
    expect(removed).toMatchObject({ _id: oid(f.invoiceId), status: 'draft', no: f.no, supplierId: oid(supplier),
      amount: 35750, fileIds: [f.file], date: before[1]?.date, note: 'Учебные реквизиты D9A910', deletedAt: expect.any(Date) });
    expect(await db().collection('photos').findOne({ _id: f.file })).toMatchObject({ deletedAt: null, entityId: oid(f.invoiceId) });
    await http().get(f.path).set(admin).expect(404);
    expect(afterRows).toHaveLength(6);
    expect(links).toHaveLength(6);
    expect(links.every(link => String(link.basketId) === result.basketId)).toBe(true);
    for (const row of afterRows) {
      const source = before[2].find(item => String(item._id) === String(row._id))!;
      expect(row).toMatchObject({ num: source.num, status: 'requested', qty: source.qty, priceHint: source.priceHint, supplierId: source.supplierId });
      expect(row.invoiceId).toBeUndefined();
      expect(row.invoiceNo).toBeUndefined();
      expect(row.invoiceDate).toBeUndefined();
    }
    expect(payments).toEqual(before[4]);
    expect(movements).toEqual(before[5]);
    expect(audit).toHaveLength(2);
    expect(audit.map(entry => entry.action).sort()).toEqual(['supply.basket.order.returned', 'supply.invoice.deleted']);
    // Справочная сумма открытых заявок включает обе стадии, остаток и резерв сохраняются.
    expect(stockBefore.ordered).toBe(33);
    expect(await get('/api/stock/items/' + material)).toEqual(stockBefore);
    const restored = await get(baskets + '/' + result.basketId);
    expect(restored.linkedRequests.map((row: SourceLine) => [row.id, row.num]).sort())
      .toEqual(f.rows.map(row => [row.id, row.num]).sort());
    const withoutBasket = (await http().get(requests).set(admin)
      .query({ status: 'requested', search: f.name, excludeBaskets: 1 }).expect(200)).body;
    expect(withoutBasket.total).toBe(0);
    const next = await order(result.basketId, restored.revision, f.ids);
    expect(next.invoiceIds).toHaveLength(1);
    expect(next.invoiceIds[0]).not.toBe(f.invoiceId);
    expect(next.operationId).not.toBe(f.operationId);
    expect((await back(f.basketId, f.operationId, f.confirmation, manager).expect(200)).body).toEqual(result);
    expect(await get(invoices + '/' + next.invoiceIds[0])).toMatchObject({ status: 'draft', amount: 35750 });
    expect((await snapshot(f))[6]).toEqual(audit);
  });

  it('блокирует устаревшие реквизиты и чужую строку счёта без частичных изменений', async () => {
    const f = await prepare('версия');
    await patch(f.path, { no: f.no + '-новый' });
    const changed = await get(f.path);
    const beforeStale = await snapshot(f);
    await back(f.basketId, f.operationId, f.confirmation, manager).expect(409);
    await back(f.basketId, f.operationId, { id: String(new Types.ObjectId()), version: changed.version }, manager).expect(409);
    expect(await snapshot(f)).toEqual(beforeStale);
    const showingChanged = (await board(f, manager)).body;
    expect(showingChanged.items[0].basketOrder.returnWithDetach).toMatchObject({ invoiceId: f.invoiceId,
      no: f.no + '-новый', amount: 35750, version: changed.version });
    // У старого документа сумма в шапке могла перестать сходиться с суммой исходных строк.
    await db().collection('supplyinvoices').updateOne({ _id: oid(f.invoiceId) }, { $inc: { amount: 1 } });
    const disagreed = await snapshot(f);
    expect((await board(f, manager)).body.items[0].basketOrder).not.toHaveProperty('returnWithDetach');
    await back(f.basketId, f.operationId, { id: f.invoiceId, version: changed.version }, manager).expect(409);
    expect(await snapshot(f)).toEqual(disagreed);
    await db().collection('supplyinvoices').updateOne({ _id: oid(f.invoiceId) }, { $inc: { amount: -1 } });

    const outside = await line('Заявка вне исходной партии D9A910', 1, 150);
    await http().post(f.path + '/requests').set(admin).send({ requestIds: [outside.id] }).expect(200);
    const withOutside = await get(f.path);
    expect(withOutside.requests).toHaveLength(7);
    const blocked = await snapshot(f, [outside.id]);
    expect((await board(f, manager)).body.items[0].basketOrder).not.toHaveProperty('returnWithDetach');
    await back(f.basketId, f.operationId, { id: f.invoiceId, version: withOutside.version }, manager).expect(409);
    expect(await snapshot(f, [outside.id])).toEqual(blocked);
  });

  it('отвязывает выставленный счёт с плановым долгом и возвращает ту же партию', async () => {
    const f = await prepare('выставлен без оплаты');
    await patch(f.path, { date: '2026-10-21', payerCompanyId: payer, issue: true });
    const issued = await get(f.path);
    expect(issued).toMatchObject({ status: 'issued', paidAmount: 0, balanceDue: 35750 });
    const visible = (await board(f, manager)).body;
    expect(visible.items[0].basketOrder.returnWithDetach).toMatchObject({
      invoiceId: f.invoiceId, no: f.no, amount: 35750, version: issued.version,
    });
    const confirmation = { id: f.invoiceId, version: issued.version };
    const accepted = await back(f.basketId, f.operationId, confirmation, manager).expect(200);
    expect(accepted.body.requestIds).toEqual(f.ids);
    const replay = await back(f.basketId, f.operationId, confirmation, manager).expect(200);
    expect(replay.body).toEqual(accepted.body);
    const state = await snapshot(f);
    expect(state[1]).toMatchObject({ status: 'issued', no: f.no, deletedAt: expect.any(Date) });
    expect(state[2]).toHaveLength(6);
    expect(state[2].every(row => row.status === 'requested' && row.invoiceId == null)).toBe(true);
    expect(state[4]).toEqual([]);
    expect(state[5]).toEqual([]);
  });

  it('поздний аванс и его сторно закрывают возврат по уже открытой квитанции', async () => {
    const f = await prepare('платёж');
    await patch(f.path, { date: '2026-10-21', payerCompanyId: payer, issue: true });
    await http().post(f.path + '/payments').set(admin)
      .send({ clientUid: randomUUID(), date: '2026-10-22', amount: 750 }).expect(200);
    const paid = await get(f.path);
    expect(paid).toMatchObject({ paidAmount: 750, balanceDue: 35000, paymentState: 'partial' });
    const advance = await snapshot(f);
    await back(f.basketId, f.operationId, f.confirmation, manager).expect(409);
    await back(f.basketId, f.operationId, { id: f.invoiceId, version: paid.version }, manager).expect(409);
    expect(await snapshot(f)).toEqual(advance);

    await http().post(`${f.path}/payments/${paid.payments[0].id}/void`).set(admin)
      .send({ confirm: true, clientUid: randomUUID(), reason: 'Учебное сторно аванса' }).expect(200);
    const voided = await get(f.path);
    expect(voided).toMatchObject({ paidAmount: 0, paymentsTotal: 1, payments: [{ state: 'voided', amount: 750 }] });
    // У исторического счёта статус мог вернуться в draft. Сторнированный платёж остаётся фактом.
    await db().collection('supplyinvoices').updateOne({ _id: oid(f.invoiceId) }, { $set: { status: 'draft' } });
    const storno = await snapshot(f);
    expect((await board(f, manager)).body.items[0].basketOrder).not.toHaveProperty('returnWithDetach');
    await back(f.basketId, f.operationId, { id: f.invoiceId, version: voided.version }, manager).expect(409);
    expect(await snapshot(f)).toEqual(storno);
  });

  it('после складской приёмки части черновик с номером и без оплаты остаётся на месте', async () => {
    const f = await prepare('приёмка');
    const row = f.rows[0];
    await http().post(`${requests}/${row.id}/receive`).set(admin)
      .send({ qty: 1, partial: true, clientUid: randomUUID() }).expect(200);
    const touched = await get(f.path);
    expect(touched).toMatchObject({ status: 'draft', paidAmount: 0, receiptBoundaryAt: expect.any(String),
      requests: expect.arrayContaining([expect.objectContaining({ id: row.id, receivedQty: 1, status: 'ordered' })]) });
    const received = await snapshot(f);
    expect(received[5]).toHaveLength(1);
    expect((await board(f, manager)).body.items[0].basketOrder).not.toHaveProperty('returnWithDetach');
    await back(f.basketId, f.operationId, { id: f.invoiceId, version: touched.version }, manager).expect(409);
    expect(await snapshot(f)).toEqual(received);
  });

  it('отказывает, когда у черновика есть подтверждение оплаты без даты', async () => {
    const f = await prepare('без-даты');
    // Воспроизводим старый черновик, сохранивший историю подтверждения без записи в платёжном реестре.
    await db().collection('supplyinvoices').updateOne({ _id: oid(f.invoiceId) },
      { $set: { undatedPaymentEvidence: { state: 'pending', amountRub: 750 } } });
    const before = await snapshot(f);
    expect(before[4]).toEqual([]);
    expect((await board(f, manager)).body.items[0].basketOrder).not.toHaveProperty('returnWithDetach');
    await back(f.basketId, f.operationId, f.confirmation, manager).expect(409);
    expect(await snapshot(f)).toEqual(before);
  });

  it('при сбое второго аудита не оставляет удалённый счёт, подвинутые заявки или отдельный первый аудит', async () => {
    const f = await prepare('атомарность');
    const before = await snapshot(f);
    const service = ctx!.app.get(AuditService);
    const realLog = service.log.bind(service);
    const log = jest.spyOn(service, 'log').mockImplementation(async (event, session) => {
      if (event.action === 'supply.basket.order.returned') throw new Error('Учебный сбой записи аудита C307-D9A910');
      return realLog(event, session);
    });
    try { await back(f.basketId, f.operationId, f.confirmation, manager).expect(500); }
    finally { log.mockRestore(); }
    expect(await snapshot(f)).toEqual(before);
    const result = await back(f.basketId, f.operationId, f.confirmation, manager).expect(200);
    expect(result.body.requestIds).toHaveLength(6);
    expect((await snapshot(f))[6]).toHaveLength(2);
  });
});
