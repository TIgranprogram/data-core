import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C371 · поставщик первичного документа', () => {
  let ctx: TestContext, admin: string;
  const payer = new Types.ObjectId(), namesake = new Types.ObjectId();
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const base = '/api/supply/imports';
  const get = (query: object) => http().get(base).set(authHeader(admin)).query({ view: 'log', ...query }).expect(200);
  const register = (data: object, token = admin) => http().post(base + '/register').set(authHeader(token)).send(data);
  const inn = '7703991118', name = 'ООО «СТИЛМАН»';
  const invoice = (n: number) => ({
    kind: 'incoming-invoice', source: 'MAX', group: 'Учебная группа', sourceId: n.toString(16).padStart(64, '0'),
    sha256: (n + 100).toString(16).padStart(64, '0'), companyId: String(payer), supplierInn: inn, supplierName: name,
    number: 'QA-C371-' + n, date: '2026-12-01', currency: 'RUB', amount: 120, vatMode: 'included', vatRate: 20, vatAmount: 20,
    lines: [{ title: 'Прокладка М8', unit: 'шт', quantity: 2, price: 60, amount: 120 }],
  });
  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    await db().collection('organizations').insertMany([
      { _id: payer, inn: '7703991125', name: 'Учебная фирма', isOurCompany: true },
      { _id: namesake, inn: '7703991132', name, type: ['supplier'] },
      { inn: '7703991157', name, type: ['supplier'], deletedAt: new Date() },
    ]);
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('параллельные загрузки дают одну карточку, одноимённый с другим ИНН выбирается отдельно', async () => {
    const [a, b] = await Promise.all([register(invoice(1)).expect(200), register(invoice(2)).expect(200)]);
    const cards = await db().collection('organizations').find({ inn }).toArray();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ name, type: ['supplier'], isOurCompany: false });
    const supplierId = String(cards[0]._id);
    expect((await register(invoice(1)).expect(200)).body).toMatchObject({ repeated: true, id: a.body.id });
    expect((await register({ ...invoice(2), supplierId }).expect(200)).body).toMatchObject({ repeated: true, id: b.body.id });
    await register({ ...invoice(3), supplierInn: '7703991132', supplierName: '  ООО   "СТИЛМАН" ' }).expect(200);
    expect((await get({ supplierId })).body.total).toBe(2);
    expect((await get({ supplierId: String(namesake) })).body.total).toBe(1);
    expect((await get({ supplier: 'ооо   "стилман"' })).body.total).toBe(3);
    expect((await get({ supplierId, view: 'review' })).body.total).toBe(2);
    const conflicting = { ...invoice(4), sha256: invoice(1).sha256, supplierInn: '7703991140' };
    expect((await register(conflicting).expect(200)).body.supplierPending).toBe(true);
    expect(await db().collection('organizations').countDocuments({ inn: conflicting.supplierInn })).toBe(0);
    expect(await db().collection('supplyrequests').countDocuments()).toBe(0);
    expect(await db().collection('supplyinvoices').countDocuments()).toBe(0);
  });

  it('повтор старого источника с тем же ID и проверенными реквизитами не создаёт вторую запись', async () => {
    const data = { ...invoice(50), supplierId: String(namesake), supplierInn: '7703991132' };
    const first = await register({ ...data, supplierInn: undefined, supplierName: undefined }).expect(200);
    expect((await register(data).expect(200)).body).toEqual({ id: first.body.id, repeated: true });
    await register({ ...data, supplierInn: inn }).expect(409);
    await register({ ...data, supplierName: 'Чужой поставщик' }).expect(409);
  });

  it('неверный ИНН, конфликт ID, наша фирма и архив не дают бизнес-ключ для проведения', async () => {
    for (const [i, change] of [{ supplierInn: '7703991117' }, { supplierId: String(namesake), supplierInn: '7703991140' },
      { supplierInn: '7703991125' }, { supplierInn: '7703991157' }, { supplierInn: undefined },
      { supplierInn: '7703991140', amount: 121 }, { supplierInn: '7703991140', supplierName: 'ООО' }].entries()) {
      const data = { ...invoice(i + 10), ...change };
      const result = await register(data).expect(200);
      const row = await db().collection('supplyimports').findOne({ _id: new Types.ObjectId(result.body.id) });
      expect(row?.input.supplierId).toBeUndefined();
      expect(row?.businessKey).toBeFalsy();
      expect((await get({ view: 'review', number: data.number })).body.items[0].reason).toContain('поставщика');
    }
    expect(await db().collection('organizations').countDocuments({ inn: '7703991140' })).toBe(0);
  });

  it('ключ MAX сопоставляет существующего поставщика, но не создаёт организацию', async () => {
    const key = (await http().post('/api/desktop/pairing-keys').set(authHeader(admin))
      .send({ label: 'ERP', scope: { access: 'max-invoices' }, ttl: '7d', apiBaseUrl: 'http://localhost:3001' }).expect(201)).body;
    const known = await register({ ...invoice(21), supplierInn: '7703991132' }, key.apiKey).expect(200);
    const data = { ...invoice(22), supplierInn: '7703991164' };
    const unknown = await register(data, key.apiKey).expect(200);
    expect(known.body).not.toHaveProperty('supplierPending');
    expect(unknown.body.supplierPending).toBe(true);
    expect((await register(data, key.apiKey).expect(200)).body).toMatchObject({ repeated: true, supplierPending: true });
    const row = (id: string) => db().collection('supplyimports').findOne({ _id: new Types.ObjectId(id) });
    expect((await row(known.body.id))?.input.supplierId).toBe(String(namesake));
    expect((await row(unknown.body.id))?.input.supplierId).toBeUndefined();
    expect(await db().collection('organizations').countDocuments({ inn: '7703991164' })).toBe(0);
    await http().post('/api/organizations').set(authHeader(key.apiKey)).send({ inn: '7703991164', name }).expect(403);
    const { version } = (await get({ number: data.number })).body.items[0];
    await register({ ...data, version }, key.apiKey).expect(403);
    await register({ ...data, version: '0'.repeat(64) }).expect(409);
    expect(await db().collection('organizations').countDocuments({ inn: data.supplierInn })).toBe(0);
    expect((await register({ ...data, version }).expect(200)).body).not.toHaveProperty('supplierPending');
    const corrected = await row(unknown.body.id);
    expect((await register({ ...data, version }).expect(200)).body).toMatchObject({ repeated: true, id: unknown.body.id });
    await register({ ...data, version: '0'.repeat(64) }).expect(409);
    expect((await row(unknown.body.id))?.history).toEqual(corrected?.history);
    const created = await db().collection('organizations').findOne({ inn: data.supplierInn });
    expect(created).toBeTruthy();
    expect((await row(unknown.body.id))?.input.supplierId).toBe(String(created!._id));
  });
});
