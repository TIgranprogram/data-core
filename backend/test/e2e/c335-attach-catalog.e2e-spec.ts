import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const base = '/api/supply/baskets';
const invoices = '/api/supply/invoices';

describe('C335: каталожные строки в существующий черновик', () => {
  let ctx: TestContext | undefined;
  let auth: ReturnType<typeof authHeader>;
  const http = () => request(ctx!.app.getHttpServer());
  const read = async (path: string) => (await http().get(path).set(auth).expect(200)).body;
  const order = (id: string, value: object) => http().post(`${base}/${id}/order`).set(auth).send(value);

  beforeAll(async () => {
    const uri = new URL(process.env.MONGO_URI ?? 'mongodb://invalid');
    const database = process.env.MONGO_DB_TEST ?? '';
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname) || !/^datacore-test(?:-[a-zA-Z0-9_-]+)?$/.test(database)
      || uri.pathname !== '/' + database || uri.searchParams.get('replicaSet') !== 'rs0') throw new Error('Требуется выделенная учебная база C335');
    ctx = await createTestApp({ strictValidation: true });
    auth = authHeader((await loginAsAdmin(ctx.app)).access);
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('переносит сырую каталожную строку и смешанную группу между черновиками без создания заявок', async () => {
    const db = ctx!.connection.db!;
    const supplier = await db.collection('organizations').insertOne({ name: 'Поставщик смешанного переноса', inn: '9900033594' });
    const supplierId = String(supplier.insertedId);
    async function material(name: string) {
      return (await http().post('/api/stock/items').set(auth).send({ name, categoryName: 'Учебный перенос', unit: 'шт' })
        .expect(201)).body.id as string;
    }
    const x = await material('Перенос X C335'), y = await material('Перенос Y C335');
    const [raw, mixed] = [{ materialId: x, supplierId, qty: 7, article: 'C335-RAW', note: 'Сохранить примечание' },
      { materialId: y, supplierId, qty: 5, article: 'C335-MIXED' }];
    const origin = (await http().post(base).set(auth).send({ rows: [raw, mixed] }).expect(201)).body;
    const target = (await http().post(base).set(auth).send({ rows: [] }).expect(201)).body;
    const linked = (await http().post('/api/supply/requests').set(auth).send({ title: 'Linked C335', materialId: x,
      supplierId, qty: 1, unit: 'шт' }).expect(201)).body;
    const move = (body: object) => http().post(`${base}/request-move`).set(auth).send(body);
    await move({ requestIds: [linked.id], target: { id: origin.id, revision: origin.revision } }).expect(200);
    const start = await read(`${base}/${origin.id}`);
    const count = await db.collection('supplyrequests').countDocuments();
    const moveRaw = { source: { id: origin.id, revision: start.revision }, target: { id: target.id, revision: target.revision },
      requestIds: [], rowIndexes: [0] };
    await move(moveRaw).expect(200);
    await move(moveRaw).expect(200);
    expect((await read(`${base}/${target.id}`)).rows).toMatchObject([raw]);
    const left = await read(`${base}/${origin.id}`), right = await read(`${base}/${target.id}`);
    const group = { source: { id: origin.id, revision: left.revision }, target: { id: target.id, revision: right.revision },
      requestIds: [linked.id], rowIndexes: [0], supplierId };
    await move({ ...group, requestIds: [] }).expect(409);
    await move({ ...group, rowIndexes: [], requestIds: [linked.id] }).expect(409);
    await move(group).expect(200);
    await move(group).expect(200);
    const final = await read(`${base}/${target.id}`);
    expect(final.rows).toMatchObject([raw, mixed]);
    expect(final.linkedRequests.map((row: { id: string }) => row.id)).toEqual([linked.id]);
    expect((await read(`${base}/${origin.id}`)).rows).toEqual([]);
    expect(await db.collection('supplyrequests').countDocuments()).toBe(count);
  });

  it('в гонке свободная заявка достаётся либо счёту, либо корзине без двойной привязки', async () => {
    const db = ctx!.connection.db!;
    const supplier = await db.collection('organizations').insertOne({ name: 'Поставщик гонки C335', inn: '9900033595' });
    const supplierId = String(supplier.insertedId);
    const materialId = (await http().post('/api/stock/items').set(auth).send({ name: 'Позиция в гонке C335',
      categoryName: 'Учебная гонка', unit: 'шт' }).expect(201)).body.id as string;
    const raw = { materialId, qty: 3, supplierId };
    const anchor = (await http().post(base).set(auth).send({ rows: [raw] }).expect(201)).body;
    const ordered = (await order(anchor.id, { revision: anchor.revision, operationId: randomUUID(), selection: 'catalog',
      rowIndex: 0, items: [raw] }).expect(200)).body;
    const invoiceId = ordered.invoiceIds[0], invoice = await read(`${invoices}/${invoiceId}`);
    const item = (await http().post('/api/supply/requests').set(auth).send({ title: 'Свободная в гонке C335', materialId,
      supplierId, unit: 'шт', qty: 1 }).expect(201)).body;
    const basket = (await http().post(base).set(auth).send({ rows: [] }).expect(201)).body;
    const [toInvoice, toBasket] = await Promise.all([
      http().post(`${invoices}/${invoiceId}/attach-free-draft`).set(auth).send({ version: invoice.version,
        operationId: randomUUID(), requestIds: [item.id], targetRequestIds: ordered.requestIds }),
      http().post(`${base}/request-move`).set(auth).send({ requestIds: [item.id], target: { id: basket.id, revision: basket.revision } }),
    ]);
    expect([toInvoice.status, toBasket.status].sort()).toEqual([200, 409]);
    const document = await db.collection('supplyrequests').findOne({ _id: new Types.ObjectId(item.id) });
    const membership = await db.collection('supplybasketlinks').findOne({ _id: new Types.ObjectId(item.id) });
    if (toInvoice.status === 200) {
      expect(document).toMatchObject({ status: 'ordered', invoiceId: new Types.ObjectId(invoiceId) });
      expect(membership).toBeNull();
    } else {
      expect(document?.invoiceId).toBeFalsy();
      expect(document?.status).toBe('requested');
      expect(membership?.basketId).toEqual(new Types.ObjectId(basket.id));
    }
  });

  it('проверяет точные индексы, переносит смешанную группу и отдельно строку из корзины цели', async () => {
    const db = ctx!.connection.db!;
    const supplier = await db.collection('organizations').insertOne({ name: 'Поставщик каталожного теста C335', inn: '9900033591' });
    const supplierId = String(supplier.insertedId);
    const payer = (await db.collection('organizations').insertOne({ name: 'Плательщик C335', inn: '9900033592', isOurCompany: true })).insertedId;
    const foreignPayer = (await db.collection('organizations').insertOne({ name: 'Другой плательщик C335', inn: '9900033593', isOurCompany: true })).insertedId;
    async function material(name: string, categoryName = 'C335 каталог') {
      return (await http().post('/api/stock/items').set(auth).send({ name, categoryName, unit: 'шт' })
        .expect(201)).body.id as string;
    }
    const a = await material('Стяжка'), b = await material('Трещотка'), c = await material('Биты'), d = await material('Соседняя строка', 'C335 другой склад');
    const category = await db.collection('materials').findOne({ _id: new Types.ObjectId(a) });
    const role = (await http().post('/api/roles').set(auth).send({ label: 'Узкий backend C335', baseRole: 'manager',
      money: true, requestCartCreate: true, stockCategoryIds: [String(category!.categoryId)], appSections: ['requests'] }).expect(201)).body.name;
    const user = { username: 'test-c335-backend-scope', password: 'synthetic-only-c335' };
    await http().post('/api/admin/users').set(auth).send({ ...user, role }).expect(201);
    const scoped = authHeader((await http().post('/api/auth/login').send(user).expect(200)).body.access);
    const first = { materialId: a, qty: 3, supplierId };
    const next = { materialId: b, qty: 1, supplierId };
    const extra = { materialId: d, qty: 7, supplierId };
    const destination = (await http().post(base).set(auth).send({ name: 'Цель C335', rows: [first, extra] }).expect(201)).body;
    const ordered = (await order(destination.id, { revision: destination.revision, operationId: randomUUID(), selection: 'catalog',
      rowIndex: 0, items: [first] }).expect(200)).body;
    const targetInvoiceId = ordered.invoiceIds[0], invoicePath = `${invoices}/${targetInvoiceId}`;
    const incoming = (await http().post('/api/supply/requests').set(auth)
      .send({ title: 'Привязанные биты C335', qty: 5, materialId: c, supplierId, unit: 'шт', article: 'C335-BIT' }).expect(201)).body;
    const source = (await http().post(base).set(auth).send({ name: 'Источник C335', rows: [
      { ...next, article: 'C335-WRENCH' }, { materialId: a, qty: 11 },
    ] }).expect(201)).body;
    await http().post(`${base}/request-move`).set(auth).send({ target: { id: source.id, revision: source.revision }, requestIds: [incoming.id] }).expect(200);
    const draft = await read(`${base}/${source.id}`);
    await http().patch(invoicePath).set(auth).send({ payerCompanyId: String(payer) }).expect(200);
    const before = await read(invoicePath);
    const original = before.requests[0];
    const command = { revision: draft.revision, operationId: randomUUID(), mode: 'attachToDraft', selection: 'supplier',
      supplierId, targetInvoiceId, targetVersion: before.version, targetRequestIds: ordered.requestIds,
      rowIndexes: [0], requestIds: [incoming.id], items: [next] };
    await order(source.id, { ...command, rowIndexes: [1] }).expect(409);
    // В целевой корзине скрыта оставшаяся позиция, хотя сам счёт виден целиком.
    await http().post(`${base}/${source.id}/order`).set(scoped).send(command).expect(403);
    const rows = db.collection('supplyrequests');
    const existingId = new Types.ObjectId(ordered.requestIds[0]);
    const linkedId = new Types.ObjectId(incoming.id);
    const sourceHeader = await read(`${base}/${source.id}`);
    await rows.updateOne({ _id: existingId }, { $set: { invoiceNo: 'C335-CONFLICT', invoiceDate: new Date() } });
    await order(source.id, command).expect(409);
    expect((await read(invoicePath)).version).toBe(before.version);
    expect((await read(`${base}/${source.id}`)).revision).toBe(sourceHeader.revision);
    expect(await rows.findOne({ _id: linkedId })).toMatchObject({ status: 'requested' });
    await rows.updateOne({ _id: existingId }, { $unset: { invoiceNo: '', invoiceDate: '' } });
    await rows.updateOne({ _id: linkedId }, { $set: { companyId: foreignPayer } });
    await order(source.id, command).expect(409);
    expect((await read(invoicePath)).version).toBe(before.version);
    await rows.updateOne({ _id: linkedId }, { $unset: { companyId: '' } });
    const applied = (await order(source.id, command).expect(200)).body;
    expect(applied).toMatchObject({ invoiceIds: [targetInvoiceId], remaining: 1 });
    expect(applied.requestIds).toHaveLength(2);
    expect(applied.requestIds).toContain(incoming.id);
    expect((await order(source.id, command).expect(200)).body).toEqual(applied);
    expect((await read(`${base}/${source.id}`)).rows).toMatchObject([{ materialId: a, qty: 11 }]);
    const middle = await read(invoicePath);
    expect(middle.requests.find((row: { id: string }) => row.id === original.id)).toMatchObject({
      id: original.id, qty: original.qty, companyId: original.companyId,
    });
    expect(middle.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: incoming.id, qty: 5, companyId: String(payer), article: 'C335-BIT', basketOrder: expect.objectContaining({ id: source.id }) }),
      expect.objectContaining({ qty: 1, companyId: String(payer), article: 'C335-WRENCH', basketOrder: expect.objectContaining({ id: source.id }) }),
    ]));
    const fromSameBasket = await read(`${base}/${destination.id}`);
    const final = (await order(destination.id, { mode: 'attachToDraft', selection: 'catalog', supplierId, targetInvoiceId,
      revision: fromSameBasket.revision, operationId: randomUUID(), rowIndex: 0, items: [extra],
      targetVersion: middle.version, targetRequestIds: middle.requests.map((row: { id: string }) => row.id) }).expect(200)).body;
    expect(final).toMatchObject({ revision: fromSameBasket.revision + 1, remaining: 0, invoiceIds: [targetInvoiceId] });
    expect((await read(invoicePath)).requests.map((row: { qty: number }) => row.qty).sort((x: number, y: number) => x - y)).toEqual([1, 3, 5, 7]);
    const headers = await db.collection('supplyinvoices').find({ supplierId: new Types.ObjectId(supplierId) }).toArray();
    expect(headers).toHaveLength(1);
    async function makeDraft(label: string, hidden: boolean) {
      const basket = (await http().post(base).set(auth).send({ name: label, rows: [first, ...(hidden ? [extra] : [])] }).expect(201)).body;
      const operationId = randomUUID();
      const receipt = (await order(basket.id, { revision: basket.revision, operationId, selection: 'catalog', rowIndex: 0, items: [first] }).expect(200)).body;
      return { invoiceId: receipt.invoiceIds[0], ids: receipt.requestIds, basketId: basket.id, operationId };
    }
    const from = await makeDraft('Исходная проверка', false), to = await makeDraft('Целевая проверка', false);
    await http().patch(`${invoices}/${to.invoiceId}`).set(auth).send({ payerCompanyId: String(payer) }).expect(200);
    const left = await read(`${invoices}/${from.invoiceId}`), right = await read(`${invoices}/${to.invoiceId}`);
    const mergeBody = { mode: 'basketDraft', targetId: to.invoiceId, sourceVersion: left.version, targetVersion: right.version,
      sourceRequestIds: from.ids, targetRequestIds: to.ids, operationId: randomUUID(), sourceBasketId: from.basketId, sourceOperationId: from.operationId };
    const mergePath = `${invoices}/${from.invoiceId}/merge`;
    await http().post(mergePath).set(auth).send({ ...mergeBody, mode: undefined }).expect(400);
    const hiddenTarget = await makeDraft('Невидимый остаток цели', true);
    await http().get(`${invoices}/${from.invoiceId}/merge-preview`).set(scoped).query({ mode: 'basketDraft', targetId: hiddenTarget.invoiceId,
      sourceBasketId: from.basketId, sourceOperationId: from.operationId }).expect(403);
    await db.collection('organizations').updateOne({ _id: supplier.insertedId }, { $set: { deletedAt: new Date() } });
    await http().post(mergePath).set(auth).send(mergeBody).expect(409);
    expect((await read(`${invoices}/${to.invoiceId}`)).version).toBe(right.version);
    expect((await read(`${invoices}/${from.invoiceId}`)).requests).toHaveLength(1);
    await db.collection('organizations').updateOne({ _id: supplier.insertedId }, { $unset: { deletedAt: '' } });
    await http().patch(`${invoices}/${from.invoiceId}`).set(auth).send({ payerCompanyId: String(foreignPayer) }).expect(200);
    const withForeignPayer = await read(`${invoices}/${from.invoiceId}`);
    await http().post(mergePath).set(auth).send({ ...mergeBody, sourceVersion: withForeignPayer.version }).expect(409);
    expect((await read(`${invoices}/${to.invoiceId}`)).version).toBe(right.version);
    expect((await read(`${invoices}/${from.invoiceId}`)).requests).toHaveLength(1);
    await http().patch(`${invoices}/${from.invoiceId}`).set(auth).send({ payerCompanyId: String(payer) }).expect(200);
    mergeBody.sourceVersion = (await read(`${invoices}/${from.invoiceId}`)).version;
    const key = randomUUID();
    const merged = (await http().post(mergePath).set(scoped).set('Idempotency-Key', key).send(mergeBody).expect(200)).body;
    expect(merged.invoice.requests.find((row: { id: string }) => row.id === from.ids[0])).toMatchObject({ companyId: String(payer) });
    await rows.updateOne({ _id: new Types.ObjectId(from.ids[0]) }, { $set: { materialId: new Types.ObjectId(d) } });
    await http().post(mergePath).set(scoped).set('Idempotency-Key', key).send(mergeBody).expect(403);
  });
});
