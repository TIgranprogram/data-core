/**
 * C287 P2-07 — адресные пробелы идемпотентности (не дублирует c169/c171/C158/client-errors).
 * Покрывает: HTTP Idempotency-Key под JWT (путь веб-ретрая api.js) и связку clientUid+ключ на платеже с файлом.
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { getModelToken } from '@nestjs/mongoose';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin, type AuthTokens } from '../setup/admin.fixture';
import { SupplyInvoicePayment } from '../../src/modules/supply/supply-invoice-payment.schema';
import { Idempotency } from '../../src/common/idempotency/idempotency-storage.schema';

describe('C287 P2-07 — повторяемость после потери ответа', () => {
  let ctx: TestContext;
  let admin: AuthTokens;
  let manager = '';
  let payer: Types.ObjectId;
  let supplier: Types.ObjectId;
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const as = (token: string) => authHeader(token);

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = await loginAsAdmin(ctx.app);
    const user = { username: 'c287-idem-manager', password: 'c287-local-test-password' };
    await http().post('/api/admin/users').set(as(admin.access)).send({ ...user, role: 'manager' }).expect(201);
    manager = (await http().post('/api/auth/login').send(user).expect(200)).body.access;
    payer = new Types.ObjectId();
    supplier = new Types.ObjectId();
    await db().collection('organizations').insertMany([
      { _id: payer, inn: '9900000287', name: 'C287 наша', isOurCompany: true, deletedAt: null },
      { _id: supplier, inn: '9900000387', name: 'C287 поставщик', deletedAt: null },
    ]);
    await ctx.module.get(getModelToken(SupplyInvoicePayment.name)).createIndexes();
    await ctx.module.get(getModelToken(Idempotency.name)).createIndexes();
  });

  afterAll(async () => { await ctx?.cleanup(); });

  it('JWT Idempotency-Key: повтор того же тела — тот же id; чужой payload и чужой аккаунт — 409', async () => {
    const key = 'c287-units-' + randomUUID();
    const body = { symbol: 'c287-' + randomUUID().slice(0, 8), label: 'C287 единица' };
    const create = (token: string, payload = body, idem = key) =>
      http().post('/api/dicts/units').set(as(token)).set('Idempotency-Key', idem).send(payload);

    const first = await create(manager).expect(201);
    const replay = await create(manager).expect(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(await db().collection('units').countDocuments({ symbol: body.symbol })).toBe(1);
    expect(await db().collection('idempotency_records').countDocuments({
      idempotencyKey: { $regex: /^v2:/ },
    })).toBeGreaterThanOrEqual(1);

    await create(manager, { ...body, label: 'другое' }).expect(409);
    await create(admin.access).expect(409);
    await http().post('/api/dicts/units').set('Idempotency-Key', key).send(body).expect(401);
  });

  it('платёж: clientUid + Idempotency-Key + fileIds — один факт с тем же id и вложением', async () => {
    const invoice = new Types.ObjectId();
    const line = new Types.ObjectId();
    const photo = new Types.ObjectId();
    await db().collection('photos').insertOne({
      _id: photo, storageUrl: '/uploads/c287-proof.pdf', originalFilename: 'C287.pdf',
      mimeType: 'application/pdf', deletedAt: null,
    });
    await db().collection('supplyinvoices').insertOne({
      _id: invoice, no: 'C287-' + invoice, date: new Date('2026-09-01'), status: 'issued',
      amount: 100, payerCompanyId: payer, supplierId: supplier, version: 0, deletedAt: null,
    });
    await db().collection('supplyrequests').insertOne({
      _id: line, invoiceId: invoice, title: 'C287 строка', qty: 1, unit: 'шт', priceHint: 100,
      companyId: payer, supplierId: supplier, status: 'ordered', deletedAt: null, paid: false,
      invoiceDate: new Date('2026-09-01'),
    });

    const key = 'c287-pay-' + randomUUID();
    const body = {
      clientUid: 'c287-pay-uid', date: '2026-11-18', amount: 100, version: 0,
      fileIds: [String(photo)],
    };
    const pay = (token = admin.access) => http().post(`/api/supply/invoices/${invoice}/payments`)
      .set(as(token)).set('Idempotency-Key', key).send(body);

    const first = (await pay().expect(200)).body;
    const replay = (await pay().expect(200)).body;
    expect(replay.payments).toHaveLength(1);
    expect(first.payments[0].id).toBe(replay.payments[0].id);
    expect(first.payments[0].files).toEqual([{
      id: String(photo), name: 'C287.pdf', url: '/uploads/c287-proof.pdf', mime: 'application/pdf',
    }]);
    expect(await db().collection('supplyinvoicepayments').countDocuments({ invoiceId: invoice })).toBe(1);

    await http().post(`/api/supply/invoices/${invoice}/payments`)
      .set(as(admin.access)).set('Idempotency-Key', key)
      .send({ ...body, amount: 99 }).expect(409);
    // Другой JWT не читает чужой HTTP-кеш; доменный clientUid не даёт второй факт.
    const foreign = (await pay(manager).expect(200)).body;
    expect(foreign.payments[0].id).toBe(first.payments[0].id);
    expect(await db().collection('supplyinvoicepayments').countDocuments({ invoiceId: invoice })).toBe(1);
  });
});
