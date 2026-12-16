import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const baskets = '/api/supply/baskets';
const invoices = '/api/supply/invoices';
const requests = '/api/supply/requests';
const oid = (id: string) => new Types.ObjectId(id);
type Auth = ReturnType<typeof authHeader>;
type Origin = { basketId: string; operationId: string; invoiceId: string; requestId: string };

describe('C335: объединение черновиков двух корзин по HTTP', () => {
  let ctx: TestContext | undefined;
  let admin: Auth;
  let restricted: Auth;
  let supplierA: string;
  let supplierB: string;
  let payer: string;
  let materialA: string;
  let materialB: string;
  let productId: string;
  let salesOrderId: string;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  const read = async (path: string) => (await http().get(path).set(admin).expect(200)).body;

  beforeAll(async () => {
    const uri = new URL(process.env.MONGO_URI ?? 'mongodb://invalid');
    const testDb = process.env.MONGO_DB_TEST ?? '';
    if (uri.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost'].includes(uri.hostname)
        || !/^datacore-test(?:-[a-zA-Z0-9-]+)?$/.test(testDb) || uri.pathname !== '/' + testDb
        || uri.searchParams.get('replicaSet') !== 'rs0' || uri.searchParams.get('directConnection') !== 'true') {
      throw new Error('C335 QA: требуется выделенная учебная MongoDB');
    }
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const orgs = await db().collection('organizations').insertMany([
      { name: 'Учебный поставщик A C335', inn: '9900033511' },
      { name: 'Учебный поставщик B C335', inn: '9900033512' },
      { name: 'Учебный плательщик C335', inn: '9900033513', isOurCompany: true },
    ]);
    [supplierA, supplierB, payer] = Object.values(orgs.insertedIds).map(String);
    async function material(tag: string) {
      return (await http().post('/api/stock/items').set(admin)
        .send({ name: 'Учебный товар C335 ' + tag, categoryName: 'Учебная категория C335 ' + tag, unit: 'шт' })
        .expect(201)).body.id as string;
    }
    materialA = await material('A');
    materialB = await material('B');
    productId = (await http().post('/api/products').set(admin).send({
      sku: 'C335-P', name: 'Учебное изделие C335', kind: 'good', unit: 'шт',
    }).expect(201)).body.id;
    salesOrderId = (await http().post('/api/salesorders').set(admin).send({
      orderNo: 'C335-ORDER', customer: 'Учебный заказчик C335',
    }).expect(201)).body.id;
    const categoryId = String((await db().collection('materials').findOne({ _id: oid(materialA) }))!.categoryId);
    const role = (await http().post('/api/roles').set(admin).send({
      label: 'Учебный склад C335', baseRole: 'manager', money: true,
      stockCategoryIds: [categoryId], appSections: ['requests', 'products', 'salesorders'], requestCartCreate: true,
    }).expect(201)).body.name;
    const user = { username: 'test-c335-scope', password: 'synthetic-only-c335' };
    await http().post('/api/admin/users').set(admin).send({ ...user, role }).expect(201);
    restricted = authHeader((await http().post('/api/auth/login').send(user).expect(200)).body.access);
  }, 120000);

  afterAll(async () => { await ctx?.cleanup(); });

  async function line(title: string, qty: number, materialId: string, supplierId?: string, linked = false) {
    return (await http().post(requests).set(admin).send({
      title: 'C335 ' + title, qty, unit: 'шт', materialId, priceHint: 125 * qty, article: 'C335-' + title,
      supplierId, ...(linked ? { salesOrderId, orderLabel: 'Учебный заказ C335', costCenter: 'order' } : {}),
    }).expect(201)).body.id as string;
  }

  async function draft(tag: string, requestIds: string[], linked = false) {
    const created = (await http().post(baskets).set(admin).send({
      name: 'Учебная корзина C335 ' + tag, rows: [], ...(linked ? { productId } : {}),
    }).expect(201)).body;
    await http().post(baskets + '/request-move').set(admin)
      .send({ target: { id: created.id, revision: created.revision }, requestIds }).expect(200);
    return read(baskets + '/' + created.id);
  }

  async function basket(tag: string, requestIds: string[], selected: string[], linked = false) {
    const current = await draft(tag, requestIds, linked);
    const operationId = randomUUID();
    await http().post(baskets + '/' + current.id + '/order').set(admin).send({
      revision: current.revision, operationId, selection: 'requests', items: [], requestIds: selected,
    }).expect(200);
    return { basketId: current.id as string, operationId };
  }

  async function origin(container: { basketId: string; operationId: string }, requestId: string): Promise<Origin> {
    const row = await db().collection('supplyrequests').findOne({ _id: oid(requestId) });
    expect(row?.status).toBe('ordered');
    expect(row?.invoiceId).toBeInstanceOf(Types.ObjectId);
    return { ...container, requestId, invoiceId: String(row!.invoiceId) };
  }

  async function fixture(tag: string) {
    const sourceId = await line(tag + '-3', 3, materialA, supplierA, true);
    const photo = await db().collection('photos').insertOne({
      entityType: 'SupplyRequest', entityId: oid(sourceId), deletedAt: null,
      mimeType: 'image/png', storageUrl: '/uploads/c335-synthetic.png',
    });
    await http().post(requests + '/' + sourceId + '/photos').set(admin)
      .send({ photoId: String(photo.insertedId) }).expect(200);
    const targetId = await line(tag + '-1', 1, materialB, supplierA);
    const otherId = await line(tag + '-other', 2, materialA, supplierB);
    const leftId = await line(tag + '-left', 7, materialA);
    const rightId = await line(tag + '-right', 9, materialB);
    const src = await basket(tag + '-src', [sourceId, otherId, leftId], [sourceId, otherId], true);
    const dst = await basket(tag + '-dst', [targetId, rightId], [targetId]);
    return { source: await origin(src, sourceId), target: await origin(dst, targetId),
      other: await origin(src, otherId), leftId, rightId };
  }

  const preview = (source: Origin, target: Origin, auth = admin) =>
    http().get(invoices + '/' + source.invoiceId + '/merge-preview').set(auth).query({
      mode: 'basketDraft', targetId: target.invoiceId, sourceBasketId: source.basketId, sourceOperationId: source.operationId,
    });

  async function command(source: Origin, target: Origin) {
    const { body } = await preview(source, target).expect(200);
    expect(body.source).toMatchObject({ id: source.invoiceId, requestIds: [source.requestId], version: expect.any(Number) });
    expect(body.target).toMatchObject({ id: target.invoiceId, requestIds: [target.requestId], version: expect.any(Number) });
    return { mode: 'basketDraft', targetId: target.invoiceId, sourceBasketId: source.basketId,
      sourceOperationId: source.operationId, operationId: randomUUID(), sourceVersion: body.source.version,
      targetVersion: body.target.version, sourceRequestIds: body.source.requestIds, targetRequestIds: body.target.requestIds };
  }

  const merge = (source: Origin, data: object, auth = admin) =>
    http().post(invoices + '/' + source.invoiceId + '/merge').set(auth).send(data);

  const back = (origin: Origin, detachInvoice?: { id: string; version: number }) =>
    http().post(baskets + '/' + origin.basketId + '/return-order').set(admin)
      .send({ operationId: origin.operationId, ...(detachInvoice ? { detachInvoice } : {}) });

  function rowsOf(name: string, ids: string[]) {
    return db().collection(name).find({ _id: { $in: ids.map(oid) } }).sort({ _id: 1 }).toArray();
  }

  async function snapshot({ source, target, other, leftId, rightId }: Awaited<ReturnType<typeof fixture>>) {
    return {
      invoices: await rowsOf('supplyinvoices', [source.invoiceId, target.invoiceId, other.invoiceId]),
      baskets: await rowsOf('supplybaskets', [source.basketId, target.basketId]),
      lines: await rowsOf('supplyrequests', [source.requestId, target.requestId, other.requestId, leftId, rightId]),
      payments: await db().collection('supplyinvoicepayments').countDocuments(),
      movements: await db().collection('stockmovements').countDocuments(),
    };
  }

  it('сохраняет происхождение и исходные заявки, объединяет атомарно и безопасно повторяет команду', async () => {
    const f = await fixture('успех');
    const before = await snapshot(f);
    const body = await command(f.source, f.target);
    expect(await snapshot(f)).toEqual(before);
    const rival = { ...body, operationId: randomUUID() };
    const [winner, loser] = await Promise.all([merge(f.source, body), merge(f.source, rival)]);
    expect([winner.status, loser.status].filter(code => code === 200)).toHaveLength(1);
    expect([winner.status, loser.status].find(code => code !== 200)).toBe(409);
    const accepted = await snapshot(f);
    await merge(f.source, winner.status === 200 ? body : rival).expect(200);
    expect(await snapshot(f)).toEqual(accepted);
    await http().get(invoices + '/' + f.source.invoiceId).set(admin).expect(404);
    const dst = await read(invoices + '/' + f.target.invoiceId);
    expect(dst).toMatchObject({ id: f.target.invoiceId, amount: 500, requests: expect.arrayContaining([
      expect.objectContaining({ id: f.source.requestId, qty: 3, salesOrderId,
        basketOrder: expect.objectContaining({ id: f.source.basketId, operationId: f.source.operationId, productId }) }),
      expect.objectContaining({ id: f.target.requestId, qty: 1,
        basketOrder: expect.objectContaining({ id: f.target.basketId, operationId: f.target.operationId }) }),
    ]) });
    expect(dst.requests).toHaveLength(2);
    expect(dst.basketContext).toEqual({ kind: 'invoice' });
    const previous = before.lines.find(row => String(row._id) === f.source.requestId)!;
    expect(accepted.lines.find(row => String(row._id) === f.source.requestId)).toMatchObject({
      invoiceId: oid(f.target.invoiceId), supplierId: previous.supplierId, article: previous.article,
      qty: previous.qty, priceHint: previous.priceHint, salesOrderId: previous.salesOrderId, num: previous.num, photoIds: previous.photoIds,
    });
    for (const id of [f.other.requestId, f.leftId, f.rightId]) {
      expect(accepted.lines.find(row => String(row._id) === id)).toEqual(before.lines.find(row => String(row._id) === id));
    }
    expect(accepted.invoices.find(invoice => String(invoice._id) === f.other.invoiceId))
      .toEqual(before.invoices.find(invoice => String(invoice._id) === f.other.invoiceId));
    expect(accepted.baskets.map(row => row.orderReceipts)).toEqual(before.baskets.map(row => row.orderReceipts));
    expect([accepted.payments, accepted.movements]).toEqual([before.payments, before.movements]);
    for (const o of [f.source, f.target]) {
      await back(o).expect(409);
      await back(o, { id: f.target.invoiceId, version: dst.version }).expect(409);
    }
    expect(await snapshot(f)).toEqual(accepted);
    await http().patch(invoices + '/' + f.target.invoiceId).set(admin).send({
      no: 'C335-ISSUED', date: '2026-10-01', payerCompanyId: payer, issue: true,
    }).expect(200);
    expect(await read(invoices + '/' + f.target.invoiceId)).toMatchObject({ status: 'issued', requests: expect.arrayContaining([
      expect.objectContaining({ id: f.source.requestId, qty: 3, salesOrderId }),
      expect.objectContaining({ id: f.target.requestId, qty: 1 }),
    ]) });
  });

  it('отказывает при другой группе, частичном доступе, изменении версий и состава целиком', async () => {
    const f = await fixture('отказ');
    const before = await snapshot(f);
    const body = await command(f.source, f.target);
    await preview(f.source, f.other).expect(409);
    await preview(f.source, f.target, restricted).expect(403);
    await merge(f.source, body, restricted).expect(403);
    for (const changes of [{ sourceVersion: body.sourceVersion + 1 }, { targetVersion: body.targetVersion + 1 },
      { sourceRequestIds: [f.other.requestId] }, { targetRequestIds: [f.other.requestId] }, { sourceBasketId: f.target.basketId }]) {
      await merge(f.source, { ...body, ...changes }).expect(409);
    }
    expect(await snapshot(f)).toEqual(before);
    await http().patch(invoices + '/' + f.target.invoiceId).set(admin).send({
      no: 'C335-BLOCKED', date: '2026-10-01', payerCompanyId: payer, issue: true,
    }).expect(200);
    const issued = await snapshot(f);
    await preview(f.source, f.target).expect(409);
    await merge(f.source, body).expect(409);
    expect(await snapshot(f)).toEqual(issued);
  });

  async function attachCommand(from: { revision: number }, targetId: string, ids: string[], selection: 'supplier' | 'requests') {
    const target = await read(invoices + '/' + targetId);
    return { mode: 'attachToDraft', targetInvoiceId: targetId, targetVersion: target.version,
      targetRequestIds: target.requests.map((row: { id: string }) => row.id), revision: from.revision,
      operationId: randomUUID(), selection, supplierId: supplierA, requestIds: ids, items: [],
      ...(selection === 'supplier' ? { rowIndexes: [] } : {}) };
  }

  const attach = (sourceId: string, body: object, auth = admin) =>
    http().post(baskets + '/' + sourceId + '/order').set(auth).send(body);

  it('добавляет группу 1 и 5 из «Формировать» к 3 в существующий черновик, не создавая новый счёт', async () => {
    const wrench = await line('трещотка', 1, materialA, supplierA);
    const bits = await line('биты', 5, materialB, supplierA);
    const neighbor = await line('группа-сосед', 8, materialA, supplierB);
    const clamp = await line('стяжка', 3, materialB, supplierA, true);
    const source = await draft('инструмент', [wrench, bits, neighbor], true);
    const target = await origin(await basket('стяжка', [clamp], [clamp]), clamp);
    const body = await attachCommand(source, target.invoiceId, [wrench, bits], 'supplier');
    const before = await rowsOf('supplyrequests', [wrench, bits, neighbor, clamp]);
    const oldInvoices = await db().collection('supplyinvoices').countDocuments();
    const stockBefore = await db().collection('stockmovements').countDocuments();
    await attach(source.id, { ...body, requestIds: [wrench] }).expect(409);
    await attach(source.id, { ...body, targetVersion: body.targetVersion + 1 }).expect(409);
    await attach(source.id, body, restricted).expect(403);
    expect(await rowsOf('supplyrequests', [wrench, bits, neighbor, clamp])).toEqual(before);
    const response = (await attach(source.id, body).expect(200)).body;
    expect((await attach(source.id, body).expect(200)).body).toEqual(response);
    expect(response.invoiceIds).toEqual([target.invoiceId]);
    expect(await db().collection('supplyinvoices').countDocuments()).toBe(oldInvoices);
    expect(await db().collection('stockmovements').countDocuments()).toBe(stockBefore);
    const details = await read(invoices + '/' + target.invoiceId);
    expect(details.requests).toHaveLength(3);
    expect(details.amount).toBe(1125);
    expect(details.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: wrench, qty: 1, basketOrder: expect.objectContaining({ id: source.id }) }),
      expect.objectContaining({ id: bits, qty: 5, basketOrder: expect.objectContaining({ id: source.id }) }),
      expect.objectContaining({ id: clamp, qty: 3, salesOrderId }),
    ]));
    expect(details.requests.filter((row: { id: string }) => row.id === wrench || row.id === bits)
      .every((row: { salesOrderId?: string }) => !row.salesOrderId)).toBe(true);
    expect((await read(baskets + '/' + source.id)).linkedRequests.map((row: { id: string }) => row.id)).toEqual([neighbor]);
    expect((await rowsOf('supplyrequests', [neighbor]))[0]).toEqual(before.find(row => String(row._id) === neighbor));
    await http().patch(invoices + '/' + target.invoiceId).set(admin).send({
      no: 'C335-ATTACHED', date: '2026-10-01', payerCompanyId: payer, issue: true,
    }).expect(200);
    const issued = await read(invoices + '/' + target.invoiceId);
    expect(issued).toMatchObject({ status: 'issued', requests: expect.arrayContaining([
      expect.objectContaining({ id: wrench, qty: 1 }), expect.objectContaining({ id: bits, qty: 5 }),
      expect.objectContaining({ id: clamp, qty: 3, salesOrderId }),
    ]) });
  });

  it('добавляет одну заявку в уже объединённый черновик и сохраняет три происхождения', async () => {
    const f = await fixture('добавить');
    await merge(f.source, await command(f.source, f.target)).expect(200);
    const added = await line('единичная', 5, materialA, supplierA);
    const untouched = await line('невыбранная', 9, materialB, supplierA);
    const pending = await draft('единичная', [added, untouched]);
    const body = await attachCommand(pending, f.target.invoiceId, [added], 'requests');
    await attach(pending.id, body).expect(200);
    const reread = await read(invoices + '/' + f.target.invoiceId);
    expect(reread.requests).toHaveLength(3);
    expect(new Set(reread.requests.map((row: { basketOrder: { id: string } }) => row.basketOrder.id)))
      .toEqual(new Set([f.source.basketId, f.target.basketId, pending.id]));
    expect((await read(baskets + '/' + pending.id)).linkedRequests.map((row: { id: string }) => row.id)).toEqual([untouched]);
  });

  it('после переноса между счетами возвращает строку в новую корзину и сохраняет назначение', async () => {
    const movedId = await line('назад-3', 3, materialA, supplierA, true);
    const remainsId = await line('назад-5', 5, materialA, supplierA, true);
    const deliversId = await line('назад-1', 1, materialA, supplierA);
    const sourceBasket = await basket('назад-источник', [movedId, remainsId], [movedId, remainsId], true);
    const targetBasket = await basket('назад-цель', [deliversId], [deliversId]);
    const source = await origin(sourceBasket, movedId);
    const target = await origin(targetBasket, deliversId);
    const previewStart = performance.now();
    const inspected = await http().get(invoices + '/' + source.invoiceId + '/merge-preview').set(admin).query({
      mode: 'basketDraft', targetId: target.invoiceId, sourceBasketId: source.basketId,
      sourceOperationId: source.operationId, moveRequestIds: movedId,
    }).expect(200);
    const previewMs = performance.now() - previewStart;
    const { source: actualSource, target: actualTarget } = inspected.body;
    const payload = {
      mode: 'basketDraft', sourceBasketId: source.basketId, sourceOperationId: source.operationId,
      operationId: randomUUID(), targetId: target.invoiceId, sourceVersion: actualSource.version,
      targetVersion: actualTarget.version, sourceRequestIds: [movedId, remainsId],
      targetRequestIds: [deliversId], moveRequestIds: [movedId],
    };
    const mutationStart = performance.now();
    await merge(source, payload).expect(200);
    console.info('C335 drop 1: GET+POST, ' + Math.round(previewMs + performance.now() - mutationStart) + ' ms');
    await merge(source, payload).expect(200);
    expect((await read(invoices + '/' + source.invoiceId)).requests.map((row: { id: string }) => row.id)).toEqual([remainsId]);
    const combined = await read(invoices + '/' + target.invoiceId);
    expect(combined.requests.map((row: { id: string }) => row.id).sort()).toEqual([movedId, deliversId].sort());
    const body = {
      sourceVersion: combined.version, sourceRequestIds: [movedId, deliversId], moveRequestIds: [movedId],
      sourceBasketId: source.basketId, sourceOperationId: source.operationId, operationId: randomUUID(),
    };
    const returnLine = (data: object) =>
      http().post(invoices + '/' + target.invoiceId + '/return-basket-lines').set(admin).send(data);
    await returnLine({ ...body, sourceVersion: body.sourceVersion + 1 }).expect(409);
    const inferred = { ...body, sourceBasketId: undefined, sourceOperationId: undefined };
    const [closed] = await rowsOf('supplybaskets', [source.basketId]);
    expect(closed.state).toBe('submitted');
    await returnLine({ ...inferred, targetBasketId: source.basketId, targetRevision: closed.revision }).expect(409);
    const count = await db().collection('supplybaskets').countDocuments();
    const { body: returned } = await returnLine(inferred).expect(200);
    expect(returned).toMatchObject({ revision: 1, remaining: 1, requestIds: [movedId] });
    expect(returned.basketId).not.toBe(source.basketId);
    expect((await returnLine(inferred).expect(200)).body).toEqual(returned);
    expect(await db().collection('supplybaskets').countDocuments()).toBe(count + 1);
    const rest = await read(invoices + '/' + target.invoiceId);
    expect(rest.requests.map((row: { id: string }) => row.id)).toEqual([deliversId]);
    await http().get(baskets + '/' + source.basketId).set(admin).expect(404);
    expect((await rowsOf('supplybaskets', [source.basketId]))[0]).toMatchObject({
      state: 'submitted', orderReceipts: closed.orderReceipts,
    });
    expect(await read(baskets + '/' + returned.basketId)).toMatchObject({
      state: 'draft', name: null, productId, rows: [], linkedRequests: [{ id: movedId, qty: 3 }],
    });
    const [fresh] = await rowsOf('supplybaskets', [returned.basketId]);
    for (const field of ['orderReceipts', 'orderDraftChanges', 'returnReceipts', 'createHash', 'moveHashes']) {
      expect(fresh).not.toHaveProperty(field);
    }
    expect(await db().collection('supplyrequests').findOne({ _id: oid(movedId) })).toMatchObject({
      status: 'requested', salesOrderId: oid(salesOrderId), qty: 3,
    });
    expect((await db().collection('supplyrequests').findOne({ _id: oid(remainsId) }))?.status).toBe('ordered');
    const existing = await line('назад-сосед', 8, materialA, supplierA);
    const chosen = await draft('назад-явная-цель', [existing], true);
    const leftoverInvoice = await read(invoices + '/' + source.invoiceId);
    await http().post(invoices + '/' + source.invoiceId + '/return-basket-lines').set(admin).send({
      sourceVersion: leftoverInvoice.version, sourceRequestIds: [remainsId], moveRequestIds: [remainsId],
      sourceBasketId: source.basketId, sourceOperationId: source.operationId,
      targetBasketId: chosen.id, targetRevision: chosen.revision, operationId: randomUUID(),
    }).expect(200);
    await http().get(invoices + '/' + source.invoiceId).set(admin).expect(404);
    const toBasket = await read(baskets + '/' + chosen.id);
    expect(toBasket.linkedRequests.map((row: { id: string }) => row.id).sort()).toEqual([existing, remainsId].sort());
    expect((await read(invoices + '/' + target.invoiceId)).requests.map((row: { id: string }) => row.id)).toEqual([deliversId]);
  });

  it('отказывает в явном возврате в удалённую корзину и заменяет пустой черновик с сохранением заказа и организации', async () => {
    const id = await line('возврат-пустой', 2, materialA, supplierA, true);
    const source = await origin(await basket('возврат-пустой', [id], [id], true), id);
    const path = invoices + '/' + source.invoiceId;
    const cmd = { sourceVersion: (await read(path)).version, operationId: randomUUID(),
      sourceRequestIds: [id], moveRequestIds: [id] };
    const store = db().collection('supplybaskets');
    const assignment = { salesOrderLineId: new Types.ObjectId(), organizationId: oid(payer) };
    // У старых данных встречался пустой черновик с квитанцией отправки.
    await store.updateOne({ _id: oid(source.basketId) }, { $set: { state: 'draft', ...assignment } });
    const removed = (await http().post(baskets).set(admin).send({ rows: [] }).expect(201)).body;
    await store.updateOne({ _id: oid(removed.id) }, { $set: { state: 'removed' } });
    const restore = (extra = {}) => http().post(path + '/return-basket-lines').set(admin).send({ ...cmd, ...extra });
    await restore({ targetBasketId: removed.id, targetRevision: removed.revision }).expect(403);
    expect((await read(path)).requests).toMatchObject([{ id, qty: 2 }]);
    const { body: result } = await restore().expect(200);
    expect(result.basketId).not.toBe(source.basketId);
    expect(result.remaining).toBe(0);
    expect((await restore().expect(200)).body).toEqual(result);
    expect(await store.findOne({ _id: oid(result.basketId) })).toMatchObject({ ...assignment, productId: oid(productId), state: 'draft' });
    expect(await store.findOne({ _id: oid(source.basketId) })).toMatchObject({ state: 'submitted' });
    expect(await store.findOne({ _id: oid(removed.id) })).toMatchObject({ state: 'removed' });
    expect((await read(baskets + '/' + result.basketId)).linkedRequests).toMatchObject([{ id, qty: 2 }]);
  });

  it('передаёт два выбранных ID в query предпросмотра и сохраняет третий в исходном счёте', async () => {
    const first = await line('часть-первый', 1, materialA, supplierA);
    const second = await line('часть-второй', 5, materialA, supplierA);
    const third = await line('часть-третий', 7, materialA, supplierA);
    const targetLine = await line('часть-приёмник', 3, materialA, supplierA);
    const source = await origin(await basket('часть-источник', [first, second, third], [first, second, third]), first);
    const target = await origin(await basket('часть-приёмник', [targetLine], [targetLine]), targetLine);
    const sourcePath = invoices + '/' + source.invoiceId;
    const targetPath = invoices + '/' + target.invoiceId;
    const getPreview = (ids: string) => http().get(sourcePath + '/merge-preview').set(admin).query({
      mode: 'basketDraft', targetId: target.invoiceId, sourceBasketId: source.basketId,
      sourceOperationId: source.operationId, moveRequestIds: ids,
    });
    const previewStart = performance.now();
    const checked = await getPreview([first, second].join(',')).expect(200);
    const previewMs = performance.now() - previewStart;
    expect([...checked.body.source.requestIds].sort()).toEqual([first, second, third].sort());
    await getPreview([first, targetLine].join(',')).expect(409);
    const mutationStart = performance.now();
    await merge(source, {
      mode: 'basketDraft', targetId: target.invoiceId, sourceBasketId: source.basketId,
      sourceOperationId: source.operationId, operationId: randomUUID(), sourceVersion: checked.body.source.version,
      targetVersion: checked.body.target.version, sourceRequestIds: checked.body.source.requestIds,
      targetRequestIds: checked.body.target.requestIds, moveRequestIds: [first, second],
    }).expect(200);
    console.info('C335 drop 2: GET+POST, ' + Math.round(previewMs + performance.now() - mutationStart) + ' ms');
    expect((await read(sourcePath)).requests.map((row: { id: string }) => row.id)).toEqual([third]);
    expect((await read(targetPath)).requests.map((row: { id: string }) => row.id).sort())
      .toEqual([first, second, targetLine].sort());
  });

  it('отказывает в возврате, если исходную корзину по квитанции уже нельзя подтвердить', async () => {
    const id = await line('без-происхождения', 3, materialA, supplierA);
    const from = await origin(await basket('без-происхождения', [id], [id]), id);
    const invoice = await read(invoices + '/' + from.invoiceId);
    await db().collection('supplybaskets').updateOne({ _id: oid(from.basketId) }, { $set: { orderReceipts: [] } });
    const check = await http().post(invoices + '/' + from.invoiceId + '/return-basket-lines').set(admin).send({
      sourceVersion: invoice.version, sourceRequestIds: [id], moveRequestIds: [id],
      operationId: randomUUID(),
    });
    expect([403, 409]).toContain(check.status);
    expect((await read(invoices + '/' + from.invoiceId)).requests.map((row: { id: string }) => row.id)).toEqual([id]);
  });

  it('переносит сырую каталожную строку и смешанную группу между формируемыми корзинами', async () => {
    const linked = await line('формирование-связанная', 5, materialA, supplierA);
    const src = (await http().post(baskets).set(admin).send({
      name: 'Учебная C335 узнаваемый источник', rows: [
        { materialId: materialA, qty: 1, supplierId: supplierA, article: '0001' },
        { materialId: materialA, qty: 4, supplierId: supplierA, article: '0004' },
        { materialId: materialB, qty: 7, supplierId: supplierB, article: 'СОСЕД' },
      ],
    }).expect(201)).body;
    const initialTargetLine = await line('формирование-цель', 8, materialA, supplierA);
    const dst = await draft('формирование-цель', [initialTargetLine]);
    await http().post(baskets + '/request-move').set(admin)
      .send({ target: { id: src.id, revision: src.revision }, requestIds: [linked] }).expect(200);
    const initial = await read(baskets + '/' + src.id);
    const initialCount = await db().collection('supplyrequests').countDocuments();
    const move = (body: object) => http().post(baskets + '/request-move').set(admin).send(body);
    const first = {
      source: { id: src.id, revision: initial.revision }, target: { id: dst.id, revision: dst.revision },
      requestIds: [], rowIndexes: [0],
    };
    await move(first).expect(200);
    await move(first).expect(200);
    const middleSource = await read(baskets + '/' + src.id);
    const middleTarget = await read(baskets + '/' + dst.id);
    expect(middleTarget.rows).toEqual(expect.arrayContaining([expect.objectContaining({ article: '0001', qty: 1 })]));
    const group = {
      source: { id: src.id, revision: middleSource.revision }, target: { id: dst.id, revision: middleTarget.revision },
      requestIds: [linked], rowIndexes: [0], supplierId: supplierA,
    };
    await move({ ...group, rowIndexes: [0, 1] }).expect(409);
    await move(group).expect(200);
    const finalSource = await read(baskets + '/' + src.id);
    const finalTarget = await read(baskets + '/' + dst.id);
    expect(finalSource.rows.map((row: { article: string }) => row.article)).toEqual(['СОСЕД']);
    expect(finalTarget.rows.map((row: { article: string }) => row.article)).toEqual(['0001', '0004']);
    expect(finalTarget.linkedRequests.map((row: { id: string }) => row.id).sort()).toEqual([initialTargetLine, linked].sort());
    expect(await db().collection('supplyrequests').countDocuments()).toBe(initialCount);
  });

  it('добавляет свободную заявку в существующий черновик и возвращает её без создания корзины', async () => {
    const free = await line('свободная', 2, materialA, supplierA, true);
    const stay = await line('свободная-цель', 3, materialA, supplierA);
    const target = await origin(await basket('свободная-цель', [stay], [stay]), stay);
    const path = invoices + '/' + target.invoiceId;
    const before = await read(path);
    const basketCount = await db().collection('supplybaskets').countDocuments();
    const attachFree = {
      version: before.version, operationId: randomUUID(), requestIds: [free], targetRequestIds: [stay],
    };
    await http().post(path + '/attach-free-draft').set(admin).send(attachFree).expect(200);
    await http().post(path + '/attach-free-draft').set(admin).send(attachFree).expect(200);
    const linked = await read(path);
    const freeInInvoice = linked.requests.find((row: { id: string }) => row.id === free);
    expect(freeInInvoice).toMatchObject({ qty: 2, salesOrderId });
    expect(freeInInvoice.basketOrder).toBeUndefined();
    const removeFree = {
      sourceVersion: linked.version, operationId: randomUUID(), sourceRequestIds: [free, stay], moveRequestIds: [free],
    };
    const again = (data: object) => http().post(path + '/return-basket-lines').set(admin).send(data);
    expect((await again(removeFree).expect(200)).body.basketId).toBeNull();
    await again(removeFree).expect(200);
    expect((await read(path)).requests.map((row: { id: string }) => row.id)).toEqual([stay]);
    const formation = await read(requests + '?status=requested&excludeBaskets=1&search=' + encodeURIComponent('C335 свободная'));
    expect(formation.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: free, qty: 2, salesOrderId })]));
    expect(await db().collection('supplybaskets').countDocuments()).toBe(basketCount);
  });

  async function unlinkedOrder(tag: string) {
    // Как в №1210 — сначала «Заказать» без поставщика, затем поставщик назначен в карточке.
    const moved = await line(tag + '-1210', 3, materialB, undefined, true);
    const neighbour = await line(tag + '-остаток', 7, materialA, supplierB);
    const source = await basket(tag + '-DE2484', [moved, neighbour], [moved], true);
    await http().patch(requests + '/' + moved).set(admin).send({ supplierId: supplierA }).expect(200);
    const original = await line(tag + '-1169', 1, materialA, supplierA);
    const target = await origin(await basket(tag + '-DE0DB4', [original], [original]), original);
    const free = await line(tag + '-1209', 5, materialA, supplierA);
    const path = invoices + '/' + target.invoiceId;
    const submit = (body: object, auth = admin) => http().post(path + '/attach-free-draft').set(auth).send(body);
    await submit({ operationId: randomUUID(), version: (await read(path)).version,
      requestIds: [free], targetRequestIds: [original] }).expect(200);
    const board = async () => (await http().get(requests).set(admin).query({
      status: 'ordered', basketOrigins: '1', orderedBoard: '1', search: tag,
    }).expect(200)).body;
    const initial = await board();
    expect(initial).toMatchObject({ total: 3, sum: 1125 });
    const row = initial.items.find((item: { id: string }) => item.id === moved);
    expect(row).toMatchObject({ status: 'ordered', supplierId: supplierA, materialId: materialB, qty: 3,
      basketOrder: { id: source.basketId, operationId: source.operationId, requestCount: 1, canReturn: false } });
    expect(row.invoiceId).toBeFalsy();
    expect(initial.items.find((item: { id: string }) => item.id === free))
      .toMatchObject({ invoiceId: target.invoiceId, freeDraftOrigin: true });
    const destination = await read(path);
    expect(destination).toMatchObject({ status: 'draft', amount: 750 });
    expect(destination.no).toBeFalsy();
    const command = { operationId: randomUUID(), version: destination.version, requestIds: [moved],
      targetRequestIds: [original, free], sourceBasketId: row.basketOrder.id, sourceOperationId: row.basketOrder.operationId };
    const state = async () => ({
      source: (await rowsOf('supplyrequests', [moved]))[0],
      neighbours: await rowsOf('supplyrequests', [original, free, neighbour]),
      baskets: await rowsOf('supplybaskets', [source.basketId, target.basketId]),
      target: (await rowsOf('supplyinvoices', [target.invoiceId]))[0],
      counts: await Promise.all(['supplyrequests', 'supplyinvoices', 'supplybaskets', 'stockmovements',
        'supplyinvoicepayments'].map(name => db().collection(name).countDocuments())),
    });
    return { command, board, state, submit, path, source, target, original, free, neighbour, moved };
  }

  it('в «Заказать» присоединяет заявку без счёта к смешанному черновику и возвращает только её', async () => {
    const { command, board, state, submit, path, source, target, original, free, neighbour, moved } =
      await unlinkedOrder('переносбезсчёта');
    const before = await state();
    expect(before.source.companyId).toBeFalsy();
    expect(before.source.article).toBe('C335-переносбезсчёта-1210');
    const commands = [command, { ...command, operationId: randomUUID() }];
    const attempts = await Promise.all(commands.map(body => submit(body)));
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = attempts.findIndex(r => r.status === 200);
    const accepted = await state();
    expect(attempts[winner].body).toMatchObject({ targetInvoiceId: target.invoiceId, requestIds: [moved],
      version: accepted.target.version });
    expect((await submit(commands[winner]).expect(200)).body).toEqual(attempts[winner].body);
    await submit({ ...commands[winner], sourceOperationId: randomUUID() }).expect(409);
    expect(await state()).toEqual(accepted);
    expect(accepted.neighbours).toEqual(before.neighbours);
    expect(accepted.counts).toEqual(before.counts);
    expect(accepted.baskets.map(b => b.orderReceipts)).toEqual(before.baskets.map(b => b.orderReceipts));
    const facts = { num: before.source.num, materialId: oid(materialB), article: before.source.article,
      supplierId: oid(supplierA), salesOrderId: oid(salesOrderId), qty: 3, priceHint: 375 };
    expect(accepted.source).toMatchObject({ ...facts, invoiceId: oid(target.invoiceId), status: 'ordered' });
    expect(accepted.source.freeDraftOriginInvoiceId).toBeFalsy();
    expect(accepted.source.companyId).toBeFalsy();
    const reopened = await read(path);
    expect(reopened).toMatchObject({ status: 'draft', amount: 1125, requests: expect.arrayContaining([
      expect.objectContaining({ id: moved, qty: 3, salesOrderId, basketOrder: expect.objectContaining({
        id: source.basketId, operationId: source.operationId, productId }) }),
      expect.objectContaining({ id: original, qty: 1, basketOrder: expect.objectContaining({
        id: target.basketId, operationId: target.operationId }) }),
      expect.objectContaining({ id: free, qty: 5, freeDraftOrigin: true }),
    ]) });
    expect(reopened.requests).toHaveLength(3);
    const ordered = await board();
    expect(ordered).toMatchObject({ total: 3, sum: 1125 });
    expect(ordered.items.map((row: { invoiceId: string }) => row.invoiceId)).toEqual(Array(3).fill(target.invoiceId));
    expect(ordered.items.find((row: { id: string }) => row.id === moved).basketOrder)
      .toMatchObject({ id: source.basketId, operationId: source.operationId, canReturn: false });
    await http().post(baskets + '/' + source.basketId + '/return-order').set(admin)
      .send({ operationId: source.operationId }).expect(409);
    const undo = { operationId: randomUUID(), sourceVersion: reopened.version,
      sourceRequestIds: [moved, original, free], moveRequestIds: [moved],
      sourceBasketId: source.basketId, sourceOperationId: source.operationId };
    const restore = () => http().post(path + '/return-basket-lines').set(admin).send(undo).expect(200);
    expect((await restore()).body.basketId).toBe(source.basketId);
    await restore();
    const restored = await state();
    expect(restored.source).toMatchObject({ ...facts, status: 'requested' });
    expect(restored.source.invoiceId).toBeFalsy();
    expect(restored.neighbours).toEqual(before.neighbours);
    expect(restored.counts).toEqual(before.counts);
    const contents = await read(baskets + '/' + source.basketId);
    expect(contents.linkedRequests.map((item: { id: string }) => item.id).sort()).toEqual([moved, neighbour].sort());
    const remaining = await read(path);
    expect(remaining.amount).toBe(750);
    expect(remaining.requests.map((item: { id: string }) => item.id).sort()).toEqual([original, free].sort());
  });

  it('отказывает без точной пары источника, при чужом складе, смене состава и признаках проведённых операций', async () => {
    const { command, submit, state, moved, target, original, neighbour } = await unlinkedOrder('запретбезсчёта');
    const before = await state();
    await submit(command, restricted).expect(403);
    await submit({ ...command, sourceBasketId: undefined }).expect(400);
    await submit({ ...command, sourceOperationId: undefined }).expect(400);
    await submit({ ...command, sourceBasketId: String(new Types.ObjectId()) }).expect(403);
    for (const change of [{ sourceOperationId: randomUUID() }, { sourceBasketId: target.basketId },
      { sourceBasketId: undefined, sourceOperationId: undefined }, { version: command.version + 1 },
      { targetRequestIds: [original] }, { requestIds: [moved, neighbour] }]) {
      await submit({ ...command, ...change }).expect(409);
    }
    expect(await state()).toEqual(before);
    const lines = db().collection('supplyrequests');
    for (const change of [{ supplierId: oid(supplierB) }, { maxHistory: true }, { paid: true }, { receivedQty: 1 },
      { orderInWork: true }]) {
      await lines.updateOne({ _id: oid(moved) }, { $set: change });
      const current = await state();
      await submit(command).expect(409);
      expect(await state()).toEqual(current);
      await lines.replaceOne({ _id: oid(moved) }, before.source);
    }
    const otherCompany = (await db().collection('organizations').insertOne({
      name: 'Другой учебный плательщик C335', isOurCompany: true, inn: '9900033514',
    })).insertedId;
    await lines.updateOne({ _id: oid(moved) }, { $set: { companyId: otherCompany } });
    await lines.updateOne({ _id: oid(original) }, { $set: { companyId: oid(payer) } });
    const conflict = await state();
    await submit(command).expect(409);
    expect(await state()).toEqual(conflict);
    await lines.replaceOne({ _id: oid(moved) }, before.source);
    await lines.replaceOne({ _id: oid(original) }, before.neighbours.find(row => String(row._id) === original)!);
    expect(await state()).toEqual(before);
  });

  it.each(['requests', 'attach-free-draft'])('сохраняет перенос соседней строки после добавления из карточки (%s)', async (method) => {
    const sourceLine = await line('соседняя корзинная', 3, materialA, supplierA);
    const targetLine = await line('цель соседней корзинной', 1, materialA, supplierA);
    const free = await line('добавление из карточки', 2, materialA, supplierA);
    const source = await origin(await basket('соседняя', [sourceLine], [sourceLine]), sourceLine);
    const target = await origin(await basket('цель-соседняя', [targetLine], [targetLine]), targetLine);
    const path = invoices + '/' + source.invoiceId;
    const before = await read(path);
    const body = method === 'requests' ? { requestIds: [free] } : {
      version: before.version, operationId: randomUUID(), requestIds: [free], targetRequestIds: [sourceLine],
    };
    await http().post(path + '/' + method).set(admin).send(body).expect(200);
    const { body: plan } = await preview(source, target).query({ moveRequestIds: sourceLine }).expect(200);
    await merge(source, { mode: 'basketDraft', targetId: target.invoiceId, sourceBasketId: source.basketId,
      sourceOperationId: source.operationId, operationId: randomUUID(), sourceVersion: plan.source.version,
      targetVersion: plan.target.version, sourceRequestIds: plan.source.requestIds, targetRequestIds: plan.target.requestIds,
      moveRequestIds: [sourceLine] }).expect(200);
    expect((await read(path)).requests).toMatchObject([{ id: free, qty: 2 }]);
    const targetPath = invoices + '/' + target.invoiceId;
    const moved = await read(targetPath);
    const { body: returned } = await http().post(targetPath + '/return-basket-lines').set(admin).send({
      sourceVersion: moved.version, sourceRequestIds: [sourceLine, targetLine], moveRequestIds: [sourceLine],
      sourceBasketId: source.basketId, sourceOperationId: source.operationId, operationId: randomUUID(),
    }).expect(200);
    expect(returned.basketId).not.toBe(source.basketId);
    expect((await read(baskets + '/' + returned.basketId)).linkedRequests).toMatchObject([{ id: sourceLine, qty: 3 }]);
    expect((await read(targetPath)).requests).toMatchObject([{ id: targetLine, qty: 1 }]);
  });

  it('ограничивает повтор по квитанции после потери доступа к прежней строке', async () => {
    const sourceLine = await line('квитанция источник', 3, materialA, supplierA);
    const targetLine = await line('квитанция цель', 1, materialA, supplierA);
    const source = await origin(await basket('повтор-исходная', [sourceLine], [sourceLine]), sourceLine);
    const target = await origin(await basket('повтор-цель', [targetLine], [targetLine]), targetLine);
    const body = await command(source, target);
    const key = randomUUID();
    await merge(source, body, restricted).set('Idempotency-Key', key).expect(200);
    const path = invoices + '/' + target.invoiceId;
    const current = await read(path);
    await http().post(path + '/return-basket-lines').set(admin).send({
      sourceVersion: current.version, sourceRequestIds: [sourceLine, targetLine], moveRequestIds: [sourceLine],
      sourceBasketId: source.basketId, sourceOperationId: source.operationId, operationId: randomUUID(),
    }).expect(200);
    await db().collection('supplyrequests').updateOne({ _id: oid(sourceLine) }, { $set: { materialId: oid(materialB) } });
    expect((await http().get(path).set(restricted).expect(200)).body.requests).toMatchObject([{ id: targetLine }]);
    await merge(source, body, restricted).set('Idempotency-Key', key).expect(403);
    await merge(source, body, restricted).expect(403);
    await merge(source, body, restricted).set('Idempotency-Key', randomUUID()).expect(403);
    expect((await read(path)).requests).toMatchObject([{ id: targetLine }]);
  });

  it('отказывает в переносе и возврате из фактически принятого счёта', async () => {
    const f = await fixture('уже-принят');
    const move = await command(f.source, f.target);
    const path = invoices + '/' + f.source.invoiceId;
    await http().patch(path).set(admin).send({
      no: 'C335-RECEIVED', date: '2026-10-01', payerCompanyId: payer, issue: true,
    }).expect(200);
    await http().post(path + '/receive').set(admin).send({ requestIds: [f.source.requestId] }).expect(200);
    const before = await snapshot(f);
    const current = await read(path);
    await merge(f.source, move).expect(409);
    await http().post(path + '/return-basket-lines').set(admin).send({
      sourceVersion: current.version, sourceRequestIds: [f.source.requestId], moveRequestIds: [f.source.requestId],
      sourceBasketId: f.source.basketId, sourceOperationId: f.source.operationId, operationId: randomUUID(),
    }).expect(409);
    expect(await snapshot(f)).toEqual(before);
  });
});
