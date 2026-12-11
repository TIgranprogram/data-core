import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const requests = '/api/supply/requests';
const baskets = '/api/supply/baskets';
const invoices = '/api/supply/invoices';
const stock = '/api/stock/items';

interface InvoiceView {
  amount: number;
  paidAmount: number;
  balanceDue: number;
  status: string;
  requests: Array<{ qty: number; orderedQty: number | null; receivedQty?: number; unitPrice: number | null; lineAmount: number; status: string }>;
}

describe('C307-СЧЁТ: из корзины в счета, оплаты и поставки', () => {
  let ctx: TestContext | undefined;
  let admin: ReturnType<typeof authHeader>;
  let supplierA: string;
  let supplierB: string;
  let payer: string;
  let materialA: string;
  let materialB: string;
  let materialDirect: string;
  const http = () => request(ctx!.app.getHttpServer());
  const db = () => ctx!.connection.db!;
  const get = async (path: string) => (await http().get(path).set(admin).expect(200)).body;
  const createRequest = async (title: string, materialId: string, supplierId: string, qty: number, priceHint: number) =>
    (await http().post(requests).set(admin).send({ title, materialId, supplierId, unit: 'шт', qty, priceHint }).expect(201)).body;
  const moveToOrder = async (name: string, requestIds: string[]) => {
    const basket = (await http().post(baskets).set(admin).send({ rows: [], name }).expect(201)).body;
    await http().post(baskets + '/request-move').set(admin)
      .send({ target: { id: basket.id, revision: basket.revision }, requestIds }).expect(200);
    const linked = await get(baskets + '/' + basket.id);
    expect(linked.linkedRequests.map((item: { id: string }) => item.id).sort()).toEqual([...requestIds].sort());
    const operationId = randomUUID();
    const { body } = await http().post(`${baskets}/${basket.id}/order`).set(admin)
      .send({ revision: linked.revision, operationId, selection: 'all', items: [], requestIds }).expect(200);
    expect(body).toMatchObject({ operationId });
    expect([...body.requestIds].sort()).toEqual([...requestIds].sort());
    return { ...body, basketId: basket.id };
  };
  const issue = async (path: string, no: string) => (await http().patch(path).set(admin)
    .send({ no, date: '2026-10-01', payerCompanyId: payer, issue: true }).expect(200)).body;
  const payment = (path: string, amount: number, date: string, clientUid: string) =>
    http().post(path + '/payments').set(admin).send({ clientUid, date, amount }).expect(200);
  const movements = async (requestId: string) => (await db().collection('stockmovements')
    .find({ documentRef: 'SupplyRequest:' + requestId, cancelledAt: null, deletedAt: null }).sort({ _id: 1 }).toArray())
    .map(row => [row.type, row.qty]);
  const balance = async (id: string) => Number((await get(stock + '/' + id)).quantity);
  const report = (stage: string, invoice: InvoiceView, qtyOnHand: number) => {
    const { qty, orderedQty, receivedQty, unitPrice, lineAmount, status } = invoice.requests[0];
    console.log(JSON.stringify({ stage, amount: invoice.amount, paid: invoice.paidAmount, debt: invoice.balanceDue,
      invoiceStatus: invoice.status, requestStatus: status, qty, orderedQty, receivedQty: receivedQty || 0, unitPrice, lineAmount, qtyOnHand }));
  };

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = authHeader((await loginAsAdmin(ctx.app)).access);
    const companies = await db().collection('organizations').insertMany([
      { name: 'Поставщик А, C307-СЧЁТ', inn: '9900307101' },
      { name: 'Поставщик Б, C307-СЧЁТ', inn: '9900307102' },
      { name: 'Плательщик C307-СЧЁТ', isOurCompany: true, inn: '9900307103' },
    ]);
    supplierA = String(companies.insertedIds[0]);
    supplierB = String(companies.insertedIds[1]);
    payer = String(companies.insertedIds[2]);
    const makeMaterial = async (name: string) => (await http().post(stock).set(admin)
      .send({ name, categoryName: 'Крепёж C307-СЧЁТ', unit: 'шт' }).expect(201)).body.id;
    materialA = await makeMaterial('Фиксатор C307-СЧЁТ А');
    materialB = await makeMaterial('Опора C307-СЧЁТ Б');
    materialDirect = await makeMaterial('Крепёж прямой поставки C307-СЧЁТ');
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('читает исходную партию без остатка и другой партии, ограничивая деньги, изделие и склад', async () => {
    const productName = 'Игровой комплекс «Геометрия»';
    const productId = (await http().post('/api/products').set(admin)
      .send({ sku: '6108', name: productName, kind: 'good', unit: 'шт' }).expect(201)).body.id;
    const foreign = (await http().post(stock).set(admin)
      .send({ name: 'Чужой материал партии', categoryName: 'Чужой склад партии', unit: 'шт' }).expect(201)).body;
    const ownCategory = (await get(stock + '/' + materialA)).categoryId;
    const actor = async (label: string, appSections: string[], stockCategoryIds: string[], organizationId?: string, money = false) => {
      const role = (await http().post('/api/roles').set(admin)
        .send({ label, baseRole: 'manager', stockCategoryIds, appSections, money }).expect(201)).body;
      const creds = { username: label, password: 'local-c309-only' };
      await http().post('/api/admin/users').set(admin).send({ ...creds, role: role.name }).expect(201);
      if (organizationId) await db().collection('users').updateOne({ username: label },
        { $set: { organizationId: new Types.ObjectId(organizationId) } });
      return authHeader((await http().post('/api/auth/login').send(creds).expect(200)).body.access);
    };
    const limited = await actor('c309-order-limited', ['requests', 'products'], [ownCategory], undefined, true);
    const hidden = await actor('c309-order-masked', ['requests'], []);
    const orgActor = await actor('c309-order-other-org', ['requests', 'products'], [], supplierB);
    const a = await createRequest('Исходная партия A C309', materialA, supplierA, 3, 300);
    const b = await createRequest('Исходная партия Б C309', foreign.id, supplierB, 2, 200);
    const later = await createRequest('Вторая партия C309', materialA, supplierA, 1, 100);
    const laterB = await createRequest('Вторая партия Б C309', materialB, supplierA, 1, 150);
    const rest = await createRequest('Остаток C309', materialA, supplierA, 1, 100);
    const basket = (await http().post(baskets).set(admin).send({ rows: [], name: 'Поставка 6108', productId }).expect(201)).body;
    const basketPath = baskets + '/' + basket.id;
    await http().post(baskets + '/request-move').set(admin)
      .send({ target: { id: basket.id, revision: basket.revision }, requestIds: [a.id, b.id, later.id, laterB.id, rest.id] }).expect(200);
    const order = async (requestIds: string[]) => (await http().post(basketPath + '/order').set(admin)
      .send({ revision: (await get(basketPath)).revision, operationId: randomUUID(), selection: 'requests', items: [], requestIds }).expect(200)).body;
    const first = await order([a.id, b.id]);
    const second = await order([later.id, laterB.id]);
    const firstPath = basketPath + '/orders/' + first.operationId;
    const secondPath = basketPath + '/orders/' + second.operationId;
    const firstView = await get(firstPath);
    expect(firstView).toMatchObject({ id: basket.id, operationId: first.operationId, name: 'Поставка 6108', productId, productName, productSku: '6108' });
    expect(firstView.requests.map((row: { id: string }) => row.id).sort()).toEqual([a.id, b.id].sort());
    expect(firstView.requests).toContainEqual(expect.objectContaining({ id: a.id, priceHint: 300, status: 'ordered' }));
    expect((await get(secondPath)).requests.map((row: { id: string }) => row.id).sort()).toEqual([later.id, laterB.id].sort());
    expect((await get(basketPath)).linkedRequests.map((row: { id: string }) => row.id)).toEqual([rest.id]);
    expect(await get(firstPath)).toEqual(firstView);
    const masked = (await http().get(firstPath).set(hidden).expect(200)).body;
    expect(masked.productId).toBeNull();
    expect(masked).not.toHaveProperty('productSku');
    expect(masked.requests.every((row: object) => !('priceHint' in row))).toBe(true);
    await http().get(firstPath).set(limited).expect(403);
    await http().get(secondPath).set(limited).expect(200);
    const tag = async (headers = admin) => (await http().get(requests).set(headers).query({ status: 'ordered', basketOrigins: '1', search: 'Исходная партия' })
      .expect(200)).body.items.find((row: { id: string }) => row.id === a.id).basketOrder;
    // Повторный GET доски сохраняет штатные id/name и видимый артикул изделия.
    expect(await tag()).toMatchObject({ id: basket.id, name: 'Поставка 6108', operationId: first.operationId, productId, productSku: '6108', productName });
    expect(await tag(hidden)).not.toHaveProperty('productId');
    const orderInvoice = invoices + '/' + (await get(requests + '/' + a.id)).invoiceId;
    const valid = { kind: 'order', basketId: basket.id, operationId: first.operationId };
    expect((await get(orderInvoice)).basketContext).toEqual(valid);
    expect((await http().get(orderInvoice).set(limited).expect(200)).body.basketContext).toEqual({ kind: 'invoice' });
    const supplyRows = db().collection('supplyrequests');
    const foreignRequest = new Types.ObjectId(b.id);
    const originalForeignInvoice = (await supplyRows.findOne({ _id: foreignRequest }))!.invoiceId;
    await supplyRows.updateOne({ _id: foreignRequest }, { $set: { invoiceId: new Types.ObjectId(orderInvoice.split('/').pop()) } });
    const scopedBoard = (await http().get(requests).set(limited).query({ status: 'ordered', basketOrigins: '1', search: 'Исходная партия' })
      .expect(200)).body.items;
    expect(scopedBoard).toMatchObject([{ id: a.id, invoicePartial: true, invoiceAmount: null, invoiceCanAttach: false, invoiceCanReceive: false }]);
    expect(JSON.stringify(scopedBoard)).not.toContain(b.id);
    await supplyRows.updateOne({ _id: foreignRequest }, { $set: { invoiceId: originalForeignInvoice } });

    const _id = new Types.ObjectId(basket.id);
    const stored = db().collection('supplybaskets');
    await stored.updateOne({ _id }, { $set: { organizationId: new Types.ObjectId(supplierA) } });
    await http().get(firstPath).set(orgActor).expect(404);
    expect((await http().get(orderInvoice).set(orgActor).expect(200)).body.basketContext).toEqual({ kind: 'invoice' });
    const record = await stored.findOne({ _id });
    const duplicate = await stored.insertOne({ state: 'submitted', materialIds: record!.materialIds, orderReceipts: [record!.orderReceipts[0]] });
    expect((await get(orderInvoice)).basketContext).toEqual({ kind: 'invoice' });
    for (const ambiguous of [firstPath, baskets + '/' + duplicate.insertedId + '/orders/' + first.operationId]) {
      const denied = (await http().get(ambiguous).set(admin).expect(404)).body;
      expect(denied).not.toHaveProperty('requests');
      expect(denied).not.toHaveProperty('productId');
      expect(denied).not.toHaveProperty('name');
    }
    await stored.deleteOne({ _id: duplicate.insertedId });
    const aId = new Types.ObjectId(a.id);
    const originalInvoiceId = (await db().collection('supplyrequests').findOne({ _id: aId }))!.invoiceId;
    await db().collection('supplyrequests').updateOne({ _id: aId }, { $set: { invoiceId: new Types.ObjectId() } });
    await http().get(firstPath).set(admin).expect(404);
    await db().collection('supplyrequests').updateOne({ _id: aId }, { $set: { invoiceId: originalInvoiceId } });
    await stored.updateOne({ _id }, { $set: { returnReceipts: [{ operationId: first.operationId, requestIds: first.requestIds }] } });
    const returned = await stored.findOne({ _id });
    expect(await tag()).toBeUndefined();
    await http().get(firstPath).set(admin).expect(404);
    expect((await get(orderInvoice)).basketContext).toEqual({ kind: 'invoice' });
    expect((await get(secondPath)).operationId).toBe(second.operationId);
    expect(await stored.findOne({ _id })).toEqual(returned);
    const remaining = await get(basketPath);
    await http().delete(basketPath).query({ revision: remaining.revision }).set(admin).expect(204);
    await http().get(secondPath).set(admin).expect(404);
    const laterInvoice = invoices + '/' + (await get(requests + '/' + later.id)).invoiceId;
    expect((await get(laterInvoice)).basketContext).toEqual({ kind: 'invoice' });
    const standalone = (await http().get(requests).set(admin).query({ status: 'ordered', basketOrigins: '1', search: 'Вторая партия' })
      .expect(200)).body.items;
    expect(standalone.map((row: { id: string }) => row.id).sort()).toEqual([later.id, laterB.id].sort());
    expect(standalone.every((row: object) => !('basketOrder' in row))).toBe(true);
  });

  it('проводит 400 и 600 ₽ вокруг приёмки 4 + 6 шт. и сохраняет независимый черновик второго поставщика', async () => {
    const a = await createRequest('А — C307-СЧЁТ', materialA, supplierA, 10, 1000);
    const b = await createRequest('Б — C307-СЧЁТ', materialB, supplierB, 3, 840);
    const operation = await moveToOrder('Корзина C307-СЧЁТ', [a.id, b.id]);
    const orderedA = await get(requests + '/' + a.id);
    const orderedB = await get(requests + '/' + b.id);
    const boardRows = async (basketOrigins: boolean) => (await http().get(requests).set(admin)
      .query({ status: 'ordered', ...(basketOrigins ? { basketOrigins: 1 } : {}), search: 'C307-СЧЁТ' }).expect(200)).body.items;
    const boardRow = (items: Array<{ id: string }>, id: string) => items.find(item => item.id === id);
    const board = await boardRows(true);
    for (const id of [a.id, b.id]) {
      expect(boardRow(board, id)).toMatchObject({
        basketOrder: { id: operation.basketId, operationId: operation.operationId }, invoiceCanReceive: false,
      });
    }
    expect(operation.invoiceIds.sort()).toEqual([orderedA.invoiceId, orderedB.invoiceId].sort());
    expect(orderedA.invoiceId).not.toEqual(orderedB.invoiceId);
    const first = invoices + '/' + orderedA.invoiceId;
    const second = invoices + '/' + orderedB.invoiceId;
    const draftA = await get(first);
    const draftB = await get(second);
    expect(draftA).toMatchObject({ id: orderedA.invoiceId, status: 'draft', supplierId: supplierA, amount: 1000,
      requests: [{ id: a.id, num: a.num, qty: 10, lineAmount: 1000, unitPrice: 100 }] });
    expect(draftB).toMatchObject({ id: orderedB.invoiceId, status: 'draft', supplierId: supplierB, amount: 840,
      requests: [{ id: b.id, num: b.num, qty: 3, lineAmount: 840, unitPrice: 280 }] });
    await issue(first, 'C307-А-1000');
    expect(await get(first)).toMatchObject({ id: draftA.id, no: 'C307-А-1000', status: 'issued', supplierId: supplierA,
      amount: 1000, requests: [{ id: a.id, num: a.num }] });
    expect(await get(second)).toEqual(draftB);
    const openingBalance = await balance(materialA);
    const otherBalance = await balance(materialB);
    expect(openingBalance).toBe(0);
    expect(otherBalance).toBe(0);
    const advanceUid = randomUUID();
    await payment(first, 400, '2026-10-02', advanceUid);
    await payment(first, 400, '2026-10-02', advanceUid);
    const advance = await get(first);
    expect(advance).toMatchObject({ status: 'issued', paymentState: 'partial', paidAmount: 400, balanceDue: 600, amount: 1000,
      requests: [{ id: a.id, qty: 10, orderedQty: 10, lineAmount: 1000, unitPrice: 100, status: 'ordered' }], paymentsTotal: 1 });
    expect(Number(advance.requests[0].receivedQty) || 0).toBe(0);
    const advanceBoard = await boardRows(true);
    expect(boardRow(advanceBoard, a.id)).toMatchObject({ invoiceCanReceive: true });
    expect(boardRow(advanceBoard, b.id)).toMatchObject({ invoiceCanReceive: false });
    expect(boardRow(await boardRows(false), a.id)).not.toHaveProperty('invoiceCanReceive');
    expect(await movements(a.id)).toEqual([]);
    expect(await get(second)).toEqual(draftB);
    report('аванс', advance, await balance(materialA));

    const part = { qty: 4, partial: true, clientUid: randomUUID() };
    const receivePart = () => http().post(`${requests}/${a.id}/receive`).set(admin).send(part).expect(200);
    await receivePart();
    await receivePart();
    const afterPart = await get(first);
    expect(afterPart).toMatchObject({ status: 'issued', paymentState: 'partial', paidAmount: 400, balanceDue: 600, amount: 1000,
      requests: [{ id: a.id, num: a.num, qty: 6, orderedQty: 10, receivedQty: 4, lineAmount: 1000, unitPrice: 100 }] });
    expect(await balance(materialA)).toBe(openingBalance + 4);
    expect(await movements(a.id)).toEqual([['in', 4]]);
    expect(await get(second)).toEqual(draftB);
    report('принято 4, осталось 6', afterPart, await balance(materialA));
    const directDestination = { costCenter: 'smr', costObject: 'Учебный объект C307' };
    await http().post(first + '/receive').set(admin)
      .send({ requestIds: [a.id], directCostCenter: directDestination.costCenter, directCostObject: directDestination.costObject }).expect(409);
    await http().post(`${requests}/${a.id}/receive`).set(admin).send({ ...directDestination, toStock: false }).expect(409);
    expect(await get(first)).toEqual(afterPart);
    expect(await movements(a.id)).toEqual([['in', 4]]);

    const rest = () => http().post(first + '/receive').set(admin).send({ requestIds: [a.id] });
    await rest().expect(200);
    await rest().expect(409);
    const afterRest = await get(first);
    expect(afterRest).toMatchObject({ status: 'issued', paymentState: 'partial', paidAmount: 400, balanceDue: 600, amount: 1000,
      requests: [{ id: a.id, num: a.num, status: 'received', orderedQty: 10, receivedQty: 10, receivedTo: 'stock',
        lineAmount: 1000, unitPrice: 100 }] });
    expect(await balance(materialA)).toBe(openingBalance + 10);
    expect(await movements(a.id)).toEqual([['in', 4], ['in', 6]]);
    expect(await get(second)).toEqual(draftB);
    report('поставка закрыта до доплаты', afterRest, await balance(materialA));

    const finalUid = randomUUID();
    await payment(first, 600, '2026-10-05', finalUid);
    await payment(first, 600, '2026-10-05', finalUid);
    const settled = await get(first);
    expect(settled).toMatchObject({ status: 'paid', paidAmount: 1000, balanceDue: 0, amount: 1000, paymentsTotal: 2,
      requests: [{ id: a.id, num: a.num, status: 'received', orderedQty: 10, receivedQty: 10, receivedTo: 'stock',
        lineAmount: 1000, unitPrice: 100 }] });
    const ledger = await db().collection('supplyinvoicepayments')
      .find({ invoiceId: new Types.ObjectId(draftA.id), state: 'active' }).sort({ date: 1 }).toArray();
    expect(ledger.map(row => [new Date(row.date).toISOString().slice(0, 10), row.amount])).toEqual([['2026-10-02', 400], ['2026-10-05', 600]]);
    expect(await get(first)).toEqual(settled);
    expect(await movements(a.id)).toEqual([['in', 4], ['in', 6]]);
    expect(await balance(materialA)).toBe(openingBalance + 10);
    expect(await get(second)).toEqual(draftB);
    expect(await get(requests + '/' + b.id)).toEqual(orderedB);
    expect(await balance(materialB)).toBe(otherBalance);
    expect(await movements(b.id)).toEqual([]);
    report('доплата, долг закрыт', settled, await balance(materialA));
  });

  it('принимает товар на объект по счёту, без изменений остатков и движений', async () => {
    const source = await createRequest('Прямая поставка C307-СЧЁТ', materialDirect, supplierA, 7, 1470);
    const operation = await moveToOrder('Корзина прямой поставки C307-СЧЁТ', [source.id]);
    const path = invoices + '/' + operation.invoiceIds[0];
    await issue(path, 'C307-ПРЯМАЯ');
    const { ordered: beforeOrdered, ...stockBefore } = await get(stock + '/' + materialDirect);
    expect(beforeOrdered).toBe(7);
    const receipt = { requestIds: [source.id], directCostCenter: 'smr', directCostObject: 'Учебный объект C307' };
    const receive = async () => (await http().post(path + '/receive').set(admin).send(receipt).expect(200)).body;
    expect(await receive()).toMatchObject({ receivedCount: 1 });
    expect(await receive()).toMatchObject({ receivedCount: 0 });
    const direct = await get(path);
    expect(direct).toMatchObject({ status: 'issued', paidAmount: 0, balanceDue: 1470, amount: 1470,
      requests: [{ id: source.id, num: source.num, qty: 7, orderedQty: 7, receivedQty: 7, receivedTo: 'direct', status: 'received',
        costCenter: 'smr', costObject: 'Учебный объект C307', lineAmount: 1470, unitPrice: 210 }] });
    const { ordered: afterOrdered, ...stockAfter } = await get(stock + '/' + materialDirect);
    expect(afterOrdered).toBe(0);
    expect(stockAfter).toEqual(stockBefore);
    expect(await movements(source.id)).toEqual([]);
    report('прямая поставка', direct, await balance(materialDirect));
  });

  it('показывает заказанное количество при расхождении поставки и скрывает цену, если у старой строки нет надёжного исходника', async () => {
    const source = await createRequest('Расхождение количества C307-СЧЁТ', materialA, supplierA, 10, 1000);
    const operation = await moveToOrder('Корзина с расхождением C307-СЧЁТ', [source.id]);
    const path = invoices + '/' + operation.invoiceIds[0];
    await issue(path, 'C307-РАСХОЖДЕНИЕ');
    await http().post(`${requests}/${source.id}/receive`).set(admin).send({ qty: 12, clientUid: randomUUID() }).expect(200);
    const received = await get(path);
    expect(received).toMatchObject({ amount: 1000, requests: [{ id: source.id, status: 'received', qty: 10, orderedQty: 10,
      receivedQty: 12, lineAmount: 1000, unitPrice: 100 }] });
    expect(await movements(source.id)).toEqual([['in', 12]]);

    // Историческая строка могла хранить либо остаток предыдущей части, либо исходное количество.
    await db().collection('supplyrequests').updateOne({ _id: new Types.ObjectId(source.id) }, { $unset: { receiptOrderedQty: '' } });
    const legacy = await get(path);
    expect(legacy).toMatchObject({ amount: 1000, requests: [{ id: source.id, qty: 10, orderedQty: null,
      receivedQty: 12, lineAmount: 1000, unitPrice: null }] });
    report('старая строка, исходное количество неоднозначно', legacy, await balance(materialA));
  });

  it('откатывает приход 4 + 6 шт., восстанавливает 10 к приёмке и сохраняет платёж и границу соседней строки', async () => {
    const a = await createRequest('Откат прихода C307-СЧЁТ', materialA, supplierA, 10, 1000);
    const b = await createRequest('Сохраняемый частичный приход C307-СЧЁТ', materialB, supplierA, 7, 420);
    const operation = await moveToOrder('Корзина с откатом прихода C307-СЧЁТ', [a.id, b.id]);
    expect(operation.invoiceIds).toHaveLength(1);
    const path = invoices + '/' + operation.invoiceIds[0];
    await issue(path, 'C307-ОТКАТ');
    await payment(path, 400, '2026-10-02', randomUUID());
    const openingA = await balance(materialA);
    const openingB = await balance(materialB);
    const receivePart = (id: string, qty: number) => http().post(`${requests}/${id}/receive`).set(admin)
      .send({ qty, partial: true, clientUid: randomUUID() }).expect(200);
    const receiveA = () => http().post(path + '/receive').set(admin).send({ requestIds: [a.id] }).expect(200);
    await receivePart(a.id, 4);
    await receiveA();
    await receivePart(b.id, 2);

    const before = await get(path);
    const lines = (invoice: { requests: Array<{ id: string }> }, id: string) => invoice.requests.find(row => row.id === id);
    expect(lines(before, a.id)).toMatchObject({ qty: 6, orderedQty: 10, receivedQty: 10, status: 'received' });
    const partialB = lines(before, b.id);
    expect(partialB).toMatchObject({ qty: 5, orderedQty: 7, receivedQty: 2, status: 'ordered' });
    expect(before).toMatchObject({ status: 'issued', paymentState: 'partial', paidAmount: 400, balanceDue: 1020,
      amount: 1420, paymentsTotal: 1, receiptBoundaryAt: expect.any(String) });
    const payments = await get(path + '/payments');
    expect(await movements(a.id)).toEqual([['in', 4], ['in', 6]]);
    expect(await movements(b.id)).toEqual([['in', 2]]);
    expect(await balance(materialA)).toBe(openingA + 10);
    expect(await balance(materialB)).toBe(openingB + 2);

    const rollback = requests + '/' + a.id + '/rollback-receipt';
    const preview = (await http().post(rollback).set(admin).query({ dryRun: '1' }).send({}).expect(200)).body;
    expect(preview).toMatchObject({ dryRun: true, canProceed: true });
    expect(await get(path)).toEqual(before);
    const { body: restored } = await http().post(rollback).set(admin)
      .send({ confirm: true, reason: 'Учебный откат двух частей складского прихода' }).expect(200);
    expect(restored).toMatchObject({ id: a.id, num: a.num, status: 'ordered', qty: 10,
      invoiceId: operation.invoiceIds[0], priceHint: 1000 });
    expect(Number(restored.receivedQty) || 0).toBe(0);
    const after = await get(path);
    expect(after).toMatchObject({ receiptBoundaryAt: before.receiptBoundaryAt, paidAmount: 400, balanceDue: 1020,
      amount: 1420, paymentsTotal: 1 });
    expect(lines(after, a.id)).toMatchObject({ qty: 10, orderedQty: 10, unitPrice: 100, lineAmount: 1000, status: 'ordered' });
    expect(lines(after, b.id)).toEqual(partialB);
    expect(await get(path + '/payments')).toEqual(payments);
    expect(await movements(a.id)).toEqual([]);
    expect(await movements(b.id)).toEqual([['in', 2]]);
    expect(await balance(materialA)).toBe(openingA);
    expect(await balance(materialB)).toBe(openingB + 2);
    const cancelled = await db().collection('stockmovements').countDocuments({ documentRef: 'SupplyRequest:' + a.id,
      type: 'in', cancelledAt: { $type: 'date' } });
    expect(cancelled).toBe(2);

    await receiveA();
    const receivedAgain = await get(path);
    expect(lines(receivedAgain, a.id)).toMatchObject({ qty: 10, orderedQty: 10, unitPrice: 100,
      lineAmount: 1000, receivedQty: 10, status: 'received' });
    expect(lines(receivedAgain, b.id)).toEqual(partialB);
    expect(receivedAgain).toMatchObject({ receiptBoundaryAt: before.receiptBoundaryAt, paidAmount: 400, balanceDue: 1020 });
    expect(await get(path + '/payments')).toEqual(payments);
    expect(await movements(a.id)).toEqual([['in', 10]]);
    expect(await movements(b.id)).toEqual([['in', 2]]);
    expect(await balance(materialA)).toBe(openingA + 10);
    expect(await balance(materialB)).toBe(openingB + 2);
  });
});
