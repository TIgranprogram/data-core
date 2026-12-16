import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const invoices = '/api/supply/invoices';
const baskets = '/api/supply/baskets';
const requests = '/api/supply/requests';
const objectId = (id: string) => new Types.ObjectId(id);

describe('C335 · полный состав черновика и количество при привязке', () => {
  let ctx: TestContext;
  let admin: ReturnType<typeof authHeader>;
  let reader: ReturnType<typeof authHeader>;
  let materialId: string;
  const supplier = new Types.ObjectId();
  const payer = new Types.ObjectId();
  const file = new Types.ObjectId();
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const read = async (id: string) => (await http().get(invoices + '/' + id).set(admin).expect(200)).body;
  const compose = (id: string, value: object, auth = admin) =>
    http().patch(invoices + '/' + id + '/draft-composition').set(auth).send(value);
  const issue = (id: string, value: object, auth = admin) =>
    http().patch(invoices + '/' + id).set(auth).send(value);

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    await db().collection('organizations').insertMany([
      { _id: supplier, name: 'Учебный ПРОММЕТИЗ', inn: '9900033551' },
      { _id: payer, name: 'Учебный плательщик', inn: '9900033552', isOurCompany: true },
    ]);
    await db().collection('photos').insertOne({ _id: file, originalName: 'Учебный счёт.pdf', storageUrl: '/uploads/c335-draft.pdf' });
    materialId = (await http().post('/api/stock/items').set(admin)
      .send({ name: 'Учебный крепёж', categoryName: 'Состав C335', unit: 'шт' }).expect(201)).body.id;
    const role = (await http().post('/api/roles').set(admin)
      .send({ label: 'Чтение C335', baseRole: 'user', money: false, appSections: ['requests'] }).expect(201)).body.name;
    const user = { username: 'test-c335-editor-reader', password: 'synthetic-only-c335-editor' };
    await http().post('/api/admin/users').set(admin).send({ ...user, role }).expect(201);
    reader = authHeader((await http().post('/api/auth/login').send(user).expect(200)).body.access);
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  async function line(qty: number, title: string) {
    return (await http().post(requests).set(admin).send({
      title, qty, unit: 'шт', materialId, priceHint: 125 * qty, supplierId: String(supplier),
    }).expect(201)).body.id as string;
  }

  async function standalone(title: string) {
    const free = await line(10, title);
    const response = await http().post(invoices).set(admin).send({ requestIds: [free] }).expect(201);
    return { inv: response.body.items[0].id as string, free };
  }

  async function orderedFive() {
    const original: string[] = [];
    for (let i = 1; i <= 5; i++) original.push(await line(i, 'Учебная позиция ' + i));
    const basket = (await http().post(baskets).set(admin).send({ name: 'Учебная корзина пяти строк', rows: [] }).expect(201)).body;
    await http().post(baskets + '/request-move').set(admin)
      .send({ target: { id: basket.id, revision: basket.revision }, requestIds: original }).expect(200);
    const operationId = randomUUID();
    const liveBasket = (await http().get(baskets + '/' + basket.id).set(admin).expect(200)).body;
    await http().post(baskets + '/' + basket.id + '/order').set(admin).send({
      revision: liveBasket.revision, operationId, selection: 'requests', items: [], requestIds: original,
    }).expect(200);
    const basketInvoice = String((await db().collection('supplyrequests').findOne({ _id: objectId(original[0]) }))!.invoiceId);
    return { basketInvoice, original, basket: basket.id as string, operationId };
  }

  async function combined() {
    const { basketInvoice, original, basket, operationId } = await orderedFive();
    const { inv, free } = await standalone('Самостоятельная позиция №1166');
    await db().collection('supplyrequests').updateOne({ _id: objectId(free) }, { $set: { freeDraftOriginInvoiceId: objectId(inv) } });
    const source = await read(basketInvoice), target = await read(inv);
    await http().post(invoices + '/' + basketInvoice + '/merge').set(admin).send({
      mode: 'basketDraft', targetId: inv, sourceBasketId: basket, sourceOperationId: operationId,
      operationId: randomUUID(), sourceVersion: source.version, targetVersion: target.version,
      sourceRequestIds: original, targetRequestIds: [free],
    }).expect(200);
    await db().collection('supplyrequests').updateOne({ _id: objectId(free) }, { $unset: { freeDraftOriginInvoiceId: '' } });
    return { inv, free, original, basket, operationId };
  }

  it('меняет поставщика всех строк одной версией, без затрагивания соседнего счёта', async () => {
    const { inv } = await combined();
    const neighbor = await standalone('Соседняя заявка');
    const beforeNeighbor = await read(neighbor.inv);
    const before = await read(inv);
    const next = new Types.ObjectId();
    await db().collection('organizations').insertOne({ _id: next, name: 'Запасной поставщик', type: ['supplier'] });
    const data = { supplierId: String(next), draftVersion: before.version };
    await issue(inv, data, reader).expect(403);
    await issue(inv, { ...data, issue: true }).expect(400);
    await issue(inv, { ...data, draftVersion: null }).expect(400);
    await issue(inv, { ...data, supplierId: String(payer) }).expect(400);
    expect(await read(inv)).toEqual(before);
    const responses = await Promise.all([issue(inv, data), issue(inv, data)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    await issue(inv, data).expect(409);
    const after = await read(inv);
    expect(after.supplierId).toBe(String(next));
    expect(after.status).toBe('draft');
    expect(after.amount).toEqual(before.amount);
    expect(after.requests).toHaveLength(6);
    for (const row of before.requests) {
      expect(after.requests).toContainEqual(expect.objectContaining({
        id: row.id, supplierId: String(next), qty: row.qty, priceHint: row.priceHint,
      }));
    }
    expect(await read(neighbor.inv)).toEqual(beforeNeighbor);
  }, 60000);

  it('редактирует архивный самостоятельный черновик как полный состав и отклоняет устаревшие правки', async () => {
    const { inv, free } = await standalone('Учебная самостоятельная заявка');
    await db().collection('supplyrequests').updateOne({ _id: objectId(free) }, { $unset: { freeDraftOriginInvoiceId: '' } });
    const before = await read(inv);
    const edit = { version: before.version, edits: [{ requestId: free, expectedQty: 10, qty: 12 }] };
    await compose(inv, edit, reader).expect(403);
    await compose(inv, { ...edit, basketId: String(new Types.ObjectId()) }).expect(400);
    expect(await read(inv)).toEqual(before);
    const changed = (await compose(inv, edit).expect(200)).body;
    expect(changed.version).toBeGreaterThan(before.version);
    expect(changed).toMatchObject({ amount: 1500, requests: [{ id: free, qty: 12, priceHint: 1500 }] });
    await compose(inv, edit).expect(409);
    expect(await read(inv)).toEqual(changed);
  });

  it('сохраняет шесть строк со своим происхождением и привязывает счёт одним изменением', async () => {
    const { inv, free, original, basket, operationId } = await combined();
    const before = await read(inv);
    const expected = new Set([free, ...original]);
    expect(new Set(before.requests.map((row: { id: string }) => row.id))).toEqual(expected);
    const edit = { version: before.version, edits: [{ requestId: free, expectedQty: 10, qty: 12 }] };
    const changed = (await compose(inv, edit).expect(200)).body;
    expect(changed.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: free, qty: 12 }),
      ...original.map((id, i) => expect.objectContaining({ id, qty: i + 1, basketOrder: expect.objectContaining({ id: basket, operationId }) })),
    ]));
    const body = {
      issue: true, no: 'C335-' + inv.slice(-8), date: '2026-12-15', payerCompanyId: String(payer), fileIds: [String(file)],
      attachment: { version: changed.version, clientUid: randomUUID(),
        lines: [{ id: free, qty: 13, amount: 1625 }, ...original.map((id, i) => ({ id, amount: (i + 1) * 125 }))] },
    };
    await issue(inv, body, reader).expect(403);
    await issue(inv, { ...body, attachment: { ...body.attachment, version: before.version } }).expect(409);
    const withoutOne = { ...body, attachment: { ...body.attachment, lines: body.attachment.lines.slice(0, -1) } };
    await issue(inv, withoutOne).expect(409);
    await db().collection('supplyrequests').updateOne({ _id: objectId(free) }, { $set: { receiptOrderedQty: 12 } });
    await issue(inv, body).expect(409);
    await db().collection('supplyrequests').updateOne({ _id: objectId(free) }, { $unset: { receiptOrderedQty: '' } });
    const tooSmall = { ...body, attachment: { ...body.attachment,
      lines: [{ id: free, qty: 1e-310, amount: 1625 }, ...body.attachment.lines.slice(1)] } };
    await issue(inv, tooSmall).expect(400);
    expect(await read(inv)).toEqual(changed);
    const saved = (await issue(inv, body).expect(200)).body;
    expect(saved).toMatchObject({ no: body.no, status: 'issued', fileIds: [String(file)], amount: 3500 });
    expect(saved.requests).toEqual(expect.arrayContaining([expect.objectContaining({ id: free, qty: 13, lineAmount: 1625, unitPrice: 125 })]));
    expect((await issue(inv, body).expect(200)).body.version).toBe(saved.version);
    await issue(inv, { ...body, attachment: { ...body.attachment, lines: [{ id: free, qty: 14, amount: 1625 }, ...body.attachment.lines.slice(1)] } }).expect(409);
    const after = await read(inv);
    expect(after.requests).toEqual(expect.arrayContaining(original.map((id, i) =>
      expect.objectContaining({ id, qty: i + 1, basketOrder: expect.objectContaining({ id: basket, operationId }) }))));
    expect(after.requests.every((row: { paid?: boolean; receivedQty?: number }) => !row.paid && !row.receivedQty)).toBe(true);
    expect(await db().collection('stockmovements').countDocuments({ documentRef: { $in: [...expected].map(id => 'SupplyRequest:' + id) } })).toBe(0);
  });

  it('повреждённая квитанция не становится свободным источником даже при ошибочной метке', async () => {
    const { inv, free, original, basket } = await combined();
    await db().collection('supplybaskets').updateOne({ _id: objectId(basket) }, {
      $set: { orderReceipts: [{ linkedRequestIds: original.map(objectId) }], orderDraftChanges: [] },
    });
    await db().collection('supplyrequests').updateOne({ _id: objectId(original[0]) }, { $set: { freeDraftOriginInvoiceId: objectId(inv) } });
    const before = await read(inv);
    const change = { version: before.version, edits: [{ requestId: free, expectedQty: 10, qty: 12 }] };
    await compose(inv, change).expect(409);
    await compose(inv, { version: before.version, removeIds: [original[0]] }).expect(409);
    expect(await read(inv)).toEqual(before);
    const attached = {
      issue: true, no: 'C335-BLOCKED-' + inv.slice(-8), date: '2026-12-15', payerCompanyId: String(payer),
      attachment: { version: before.version, clientUid: randomUUID(),
        lines: [{ id: free, qty: 12, amount: 1500 }, ...original.map(id => ({ id, amount: 125 }))] },
    };
    await issue(inv, attached).expect(409);
    expect(await read(inv)).toEqual(before);
  });

  it('штатно снятая строка редактируется и привязывается в другом черновике, её прежние соседи сохраняются', async () => {
    const { basketInvoice, original, basket, operationId } = await orderedFive();
    const [moved, ...rest] = original;
    const before = await read(basketInvoice);
    const edit = { version: before.version, removeIds: [moved] };
    await compose(basketInvoice, edit).expect(409);
    await http().patch(invoices + '/' + basketInvoice + '/draft-basket').set(admin)
      .send({ ...edit, basketId: basket, operationId }).expect(200);
    const afterRemoval = await read(basketInvoice);
    const { inv, free } = await standalone('Самостоятельная позиция другого черновика');
    const target = await read(inv);
    await http().post(invoices + '/' + inv + '/attach-free-draft').set(admin).send({
      version: target.version, operationId: randomUUID(), requestIds: [moved], targetRequestIds: [free],
    }).expect(200);
    const joined = await read(inv);
    await compose(inv, { version: joined.version, edits: [{ requestId: moved, expectedQty: 1, qty: 2 }] }).expect(200);
    const ready = await read(inv);
    const body = {
      issue: true, no: 'C335-REUSE-' + inv.slice(-8), date: '2026-12-15', payerCompanyId: String(payer),
      attachment: { version: ready.version, clientUid: randomUUID(), lines: [{ id: free, amount: 1250 }, { id: moved, qty: 3, amount: 375 }] },
    };
    const attached = (await issue(inv, body).expect(200)).body;
    expect(attached).toMatchObject({ status: 'issued', amount: 1625 });
    expect(attached.requests).toEqual(expect.arrayContaining([expect.objectContaining({ id: moved, qty: 3, unitPrice: 125 })]));
    expect(attached.requests.find((row: { id: string }) => row.id === moved)).not.toHaveProperty('basketOrder');
    const untouched = await read(basketInvoice);
    expect(new Set(untouched.requests.map((row: { id: string }) => row.id))).toEqual(new Set(rest));
    expect(untouched).toEqual(afterRemoval);
  });
});
