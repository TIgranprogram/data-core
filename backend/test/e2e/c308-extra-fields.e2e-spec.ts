import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C308 · дополнительные поля счёта', () => {
  let ctx: TestContext;
  let auth: ReturnType<typeof authHeader>;
  const supplier = new Types.ObjectId(), payer = new Types.ObjectId();
  const http = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const url = '/api/supply/invoices/';
  async function draft() {
    const inv = new Types.ObjectId(), line = new Types.ObjectId();
    await db().collection('supplyinvoices').insertOne({ _id: inv, status: 'draft', supplierId: supplier, amount: 0, version: 3, deletedAt: null });
    await db().collection('supplyrequests').insertOne({ _id: line, invoiceId: inv, status: 'ordered', supplierId: supplier, qty: 1, title: 'Позиция', deletedAt: null });
    const details = { issue: true, no: String(inv), date: '2026-10-12', payerCompanyId: String(payer) };
    const att = { lines: [{ id: String(line), amount: 20 }], version: 3, clientUid: randomUUID() };
    return {
      get: async () => (await http().get(url + inv).set(auth).expect(200)).body,
      save: (extraFields: { name: string; value: string }[]) => http().patch(url + inv).set(auth).send({ ...details, attachment: { ...att, extraFields } }),
    };
  }
  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    auth = authHeader((await loginAsAdmin(ctx.app)).access);
    await db().collection('organizations').insertMany([
      { _id: supplier, name: 'Поставщик', inn: '9900308001' },
      { _id: payer, name: 'Плательщик', isOurCompany: true, inn: '9900308002' },
    ]);
  }, 120000);
  afterAll(async () => { await ctx?.cleanup(); });

  it('переиспользует названия, сохраняет разные значения, выдерживает одновременную привязку и повтор', async () => {
    const a = await draft(), b = await draft(), next = await draft();
    const fields = [{ name: 'Адрес доставки', value: 'Склад А' }, { name: 'Код допуска', value: 'Документ А' }];
    const other = [{ name: 'КОД   ДОПУСКА', value: 'Документ Б' }];
    expect((await a.get()).extraFieldNames).toContain('Адрес доставки');
    const results = await Promise.all([a.save(fields), a.save(fields), b.save(other)]);
    expect(results.map(r => r.status)).toEqual([200, 200, 200]);
    expect(await a.get()).toMatchObject({ extraFields: fields, amount: 20 });
    expect(await b.get()).toMatchObject({ extraFields: [{ name: 'КОД ДОПУСКА', value: 'Документ Б' }], amount: 20 });
    const nextInvoice = await next.get();
    expect(nextInvoice.extraFields).toBeUndefined();
    expect(nextInvoice.extraFieldNames.filter((n: string) => n.toLowerCase() === 'код допуска')).toHaveLength(1);
    expect(JSON.stringify(nextInvoice)).not.toContain('Документ А');
    await db().collection('supplyinvoices').insertOne({ extraFieldScope: 'org:другая', extraFields: [{ key: 'служебное', name: 'Служебное', value: 'Скрытый текст' }] });
    expect((await next.get()).extraFieldNames).not.toContain('Служебное');
  });

  it('ошибка в повторяющемся названии отменяет привязку целиком и не создаёт вариант', async () => {
    const a = await draft();
    const old = await a.get();
    await a.save([{ name: ' ДОСТАВКА ', value: '150' }]).expect(400);
    await a.save([{ name: 'Пломба', value: '1' }, { name: ' пломба ', value: '2' }]).expect(400);
    expect(await a.get()).toEqual(old);
  });
});
