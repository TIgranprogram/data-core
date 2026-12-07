import request from 'supertest';
import { Types } from 'mongoose';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin, type AuthTokens } from '../setup/admin.fixture';

/** C291: учебный счёт на отдельной БД. Прод и datacore не используются. */
const DB_NAME = 'datacore-test-c291';

describe('C291 снабжение: счёт, оплата, склад и объект', () => {
  let ctx: TestContext | undefined;
  let app: INestApplication;
  let token: AuthTokens;
  let payerId: Types.ObjectId;
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token.access);
  const reqRow = (id: string) => db().collection('supplyrequests').findOne({ _id: new Types.ObjectId(id) });
  const moves = (materialId: string) => db().collection('stockmovements').find({
    materialId: new Types.ObjectId(materialId), cancelledAt: null,
  }).toArray();

  beforeAll(async () => {
    if (process.env.MONGO_DB_TEST !== DB_NAME) {
      throw new Error(`C291: нужен MONGO_DB_TEST=${DB_NAME}, сейчас ${process.env.MONGO_DB_TEST || 'не задан'}`);
    }
    ctx = await createTestApp();
    if (ctx.connection.db?.databaseName !== DB_NAME) {
      throw new Error(`C291: подключена база ${ctx.connection.db?.databaseName}, ожидалась ${DB_NAME}`);
    }
    app = ctx.app;
    token = await loginAsAdmin(app);
    for (const name of ['supplyrequests', 'supplyinvoices', 'supplyinvoicepayments', 'organizations', 'materials', 'storageitems', 'stockmovements']) {
      await db().collection(name).deleteMany({});
    }
    payerId = new Types.ObjectId();
    await db().collection('organizations').insertOne({
      _id: payerId, name: 'Наша компания C291', inn: '9900008291', isOurCompany: true, deletedAt: null,
    });
  }, 120000);

  afterAll(async () => { await ctx?.cleanup(); });

  it('черновик из трёх заявок, частичные оплата и приёмка, повтор платежа без дубля', async () => {
    const stockMat = (await http().post('/api/stock/items').set(auth()).send({ name: 'Болт C291', unit: 'шт', categoryName: 'Крепёж' }).expect(201)).body.id as string;
    const directMat = (await http().post('/api/stock/items').set(auth()).send({ name: 'Гайка C291', unit: 'шт', categoryName: 'Крепёж' }).expect(201)).body.id as string;
    const openMat = (await http().post('/api/stock/items').set(auth()).send({ name: 'Шайба C291', unit: 'шт', categoryName: 'Крепёж' }).expect(201)).body.id as string;
    const mk = async (title: string, qty: number, priceHint: number, materialId: string) =>
      (await http().post('/api/supply/requests').set(auth()).send({
        title, qty, unit: 'шт', priceHint, materialId, supplierName: 'Поставщик C291',
      }).expect(201)).body.id as string;

    const stockId = await mk('Болт на склад', 4, 400, stockMat);
    const directId = await mk('Гайка на объект', 2, 200, directMat);
    const openId = await mk('Шайба ещё в пути', 6, 600, openMat);
    const supplier = await db().collection('organizations').findOne({ name: 'Поставщик C291', deletedAt: null });
    expect(supplier).toBeTruthy();

    const created = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [stockId, directId, openId] }).expect(201);
    expect(created.body.items).toHaveLength(1);
    const invId = created.body.items[0].id as string;
    expect(created.body.items[0]).toMatchObject({ status: 'draft', supplierName: 'Поставщик C291', amount: 1200 });
    const again = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [stockId, directId, openId] }).expect(201);
    expect(again.body.items).toHaveLength(1);
    expect(again.body.items[0].id).toBe(invId);
    expect(await db().collection('supplyinvoices').countDocuments({ deletedAt: null })).toBe(1);

    const path = `/api/supply/invoices/${invId}`;
    const issued = await http().patch(path).set(auth()).send({
      no: 'C291-1', date: '2026-12-07', payerCompanyId: String(payerId), issue: true,
    }).expect(200);
    expect(issued.body).toMatchObject({ status: 'issued', no: 'C291-1', amount: 1200 });

    const part = await http().post(`${path}/payments`).set(auth()).send({
      clientUid: 'c291-part', date: '2026-12-07', amount: 400,
    }).expect(200);
    expect(part.body).toMatchObject({ status: 'issued', paymentState: 'partial', paidAmount: 400, balanceDue: 800 });
    const partRepeat = await http().post(`${path}/payments`).set(auth()).send({
      clientUid: 'c291-part', date: '2026-12-07', amount: 400,
    }).expect(200);
    expect(partRepeat.body).toMatchObject({ paidAmount: 400, balanceDue: 800 });

    const toStock = await http().post(`${path}/receive`).set(auth()).send({ requestIds: [stockId] }).expect(200);
    expect(toStock.body.receivedCount).toBe(1);
    await http().post(`${path}/receive`).set(auth()).send({ requestIds: [stockId] }).expect(409);
    const toSite = await http().post(`${path}/receive`).set(auth()).send({
      requestIds: [directId], directCostCenter: 'smr', directCostObject: 'Учебный объект C291',
    }).expect(200);
    expect(toSite.body.receivedCount).toBe(1);
    const toSiteAgain = await http().post(`${path}/receive`).set(auth()).send({
      requestIds: [directId], directCostCenter: 'smr', directCostObject: 'Учебный объект C291',
    }).expect(200);
    expect(toSiteAgain.body.receivedCount).toBe(0);

    const rest = await http().post(`${path}/payments`).set(auth()).send({
      clientUid: 'c291-rest', date: '2026-12-07', amount: 800,
    }).expect(200);
    expect(rest.body).toMatchObject({ status: 'paid', paymentState: 'paid', paidAmount: 1200, balanceDue: 0 });
    const restRepeat = await http().post(`${path}/payments`).set(auth()).send({
      clientUid: 'c291-rest', date: '2026-12-07', amount: 800,
    }).expect(200);
    expect(restRepeat.body).toMatchObject({ status: 'paid', paidAmount: 1200, balanceDue: 0 });

    const invoice = (await http().get(path).set(auth()).expect(200)).body;
    const requestIds = (invoice.requests as Array<{ id: string }>).map((row) => row.id).sort();
    expect(requestIds).toEqual([stockId, directId, openId].sort());
    expect(invoice).toMatchObject({
      status: 'paid', no: 'C291-1', amount: 1200, paidAmount: 1200, balanceDue: 0, paymentState: 'paid',
    });
    const payments = await db().collection('supplyinvoicepayments').find({ invoiceId: new Types.ObjectId(invId) }).toArray();
    expect(payments.map((row) => row.clientUid).sort()).toEqual(['c291-part', 'c291-rest']);
    expect(new Set(payments.map((row) => row.clientUid)).size).toBe(payments.length);

    expect(await reqRow(stockId)).toMatchObject({
      invoiceId: new Types.ObjectId(invId), status: 'received', receivedTo: 'stock', receivedQty: 4, paid: true, invoiceNo: 'C291-1',
    });
    expect(await reqRow(directId)).toMatchObject({
      invoiceId: new Types.ObjectId(invId), status: 'received', receivedTo: 'direct', receivedQty: 2,
      costCenter: 'smr', costObject: 'Учебный объект C291', paid: true,
    });
    expect(await reqRow(openId)).toMatchObject({
      invoiceId: new Types.ObjectId(invId), status: 'ordered', paid: true, invoiceNo: 'C291-1',
    });
    expect((await reqRow(openId))?.receivedTo).toBeUndefined();

    expect(await moves(stockMat)).toHaveLength(1);
    expect((await moves(stockMat))[0]).toMatchObject({ qty: 4, documentRef: `SupplyRequest:${stockId}` });
    expect(await moves(directMat)).toHaveLength(0);
    expect(await moves(openMat)).toHaveLength(0);
    expect((await http().get(`/api/stock/items/${stockMat}`).set(auth()).expect(200)).body.quantity).toBe(4);
    expect((await http().get(`/api/stock/items/${directMat}`).set(auth()).expect(200)).body.quantity).toBe(0);

    const extraId = await mk('Новая позиция после счёта', 1, 50, openMat);
    const mixed = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [stockId, extraId] });
    expect(mixed.status).toBe(400);
    const second = await http().post('/api/supply/invoices').set(auth()).send({ requestIds: [extraId] }).expect(201);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.items[0].id).not.toBe(invId);
    expect(second.body.items[0]).toMatchObject({ status: 'draft', amount: 50 });
    expect(await db().collection('supplyinvoices').countDocuments({ deletedAt: null })).toBe(2);
    expect(await db().collection('supplyrequests').countDocuments({ deletedAt: null })).toBe(4);
    const reread = (await http().get(path).set(auth()).expect(200)).body;
    expect(reread.requests).toHaveLength(3);
    expect(await reqRow(extraId)).toMatchObject({ invoiceId: new Types.ObjectId(second.body.items[0].id), status: 'ordered' });
    expect(String((await reqRow(stockId))?.invoiceId)).toBe(invId);
  }, 120000);
});
