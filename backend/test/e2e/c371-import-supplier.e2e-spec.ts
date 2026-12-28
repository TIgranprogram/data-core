import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C371 · поставщик первичного документа', () => {
  let ctx: TestContext, admin: string, collector: string;
  const payer = new Types.ObjectId(), namesake = new Types.ObjectId();
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const base = '/api/supply/imports';
  const get = (query: object) => http().get(base).set(authHeader(admin)).query({ view: 'log', ...query }).expect(200);
  const register = (data: object, token = admin) => http().post(base + '/register').set(authHeader(token)).send(data);
  const row = (id: string) => db().collection('supplyimports').findOne({ _id: new Types.ObjectId(id) });
  const inn = '7703991118', name = 'ООО «СТИЛМАН»';
  const invoice = (n: number) => ({
    kind: 'incoming-invoice', source: 'MAX', group: 'Учебная группа', sourceId: n.toString(16).padStart(64, '0'),
    sha256: (n + 100).toString(16).padStart(64, '0'), companyId: String(payer), supplierInn: inn, supplierName: name,
    number: 'QA-C371-' + n, date: '2026-12-01', currency: 'RUB', amount: 120, vatMode: 'included', vatRate: 20, vatAmount: 20,
    lines: [{ title: 'Прокладка М8', unit: 'шт', quantity: 2, price: 60, amount: 120 }],
  });
  const webInvoice = (n: number, group: string, supplierInn: string) => {
    const data = { ...invoice(n), source: 'MAX_WEB', group, supplierInn };
    data.sourceId = createHash('sha256').update(JSON.stringify([data.source, group, data.sha256])).digest('hex');
    return data;
  };
  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    collector = (await http().post('/api/desktop/pairing-keys').set(authHeader(admin))
      .send({ label: 'ERP', scope: { access: 'max-invoices' }, ttl: '7d', apiBaseUrl: 'http://localhost:3001' }).expect(201)).body.apiKey;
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

  it('C372 · ключ MAX сопоставляет карточку и создаёт одну новую при одновременных загрузках MAX и MAX_WEB', async () => {
    const known = await register({ ...invoice(21), supplierInn: '7703991132' }, collector).expect(200);
    const data = { ...invoice(22), supplierInn: '7703991164' };
    expect(known.body).not.toHaveProperty('supplierPending');
    expect((await row(known.body.id))?.input.supplierId).toBe(String(namesake));
    const web = webInvoice(23, data.group, data.supplierInn);
    const [a, b, retry] = await Promise.all([data, web, data].map(d => register(d, collector).expect(200)));
    expect([a.body.repeated, retry.body.repeated].sort()).toEqual([false, true]);
    expect(retry.body.id).toBe(a.body.id);
    expect(b.body.id).not.toBe(a.body.id);
    const cards = await db().collection('organizations').find({ inn: data.supplierInn }).toArray();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ name, type: ['supplier'], isOurCompany: false });
    for (const { body } of [a, b, retry]) {
      expect(body).not.toHaveProperty('supplierPending');
      const saved = await row(body.id);
      expect(saved?.input.supplierId).toBe(String(cards[0]._id));
      expect(saved?.history).toHaveLength(1);
    }
    await register({ ...data, supplierInn: '7703991171' }, collector).expect(409);
    await http().post('/api/organizations').set(authHeader(collector)).send({ inn: '7703991171', name }).expect(403);
    await http().patch('/api/organizations/' + cards[0]._id).set(authHeader(collector)).send({ name: 'Подмена' }).expect(403);
    expect(await db().collection('organizations').countDocuments({ inn: '7703991171' })).toBe(0);
    expect(await db().collection('supplyrequests').countDocuments()).toBe(0);
    expect(await db().collection('supplyinvoices').countDocuments()).toBe(0);
  });

  it('C372 · один SHA в двух группах MAX_WEB с разными ИНН при одновременной регистрации даёт одну карточку', async () => {
    const inputs = [webInvoice(81, 'Группа А', '7703991220'), webInvoice(81, 'Группа Б', '7703991238')];
    const results = await Promise.all(inputs.map(data => register(data, collector).expect(200)));
    expect(results[0].body.id).not.toBe(results[1].body.id);
    expect(results.filter(result => result.body.supplierPending)).toHaveLength(1);
    const cards = await db().collection('organizations').find({ inn: { $in: inputs.map(data => data.supplierInn) } }).toArray();
    expect(cards).toHaveLength(1);
    for (const [i, { body }] of results.entries()) {
      const saved = await row(body.id);
      expect(saved?.input).toMatchObject(inputs[i]);
      if (body.supplierPending) {
        expect(cards[0].inn).not.toBe(inputs[i].supplierInn);
        expect(saved?.input.supplierId).toBeUndefined();
        expect(saved?.businessKey).toBeFalsy();
      } else {
        expect(cards[0].inn).toBe(inputs[i].supplierInn);
        expect(saved?.input.supplierId).toBe(String(cards[0]._id));
        expect(saved?.businessKey).toBeTruthy();
      }
    }
  });

  it('C372 · отклоняет лишние поля и неверный MAX_WEB, оставляет неполные и спорные документы без карточки', async () => {
    const data = { ...invoice(24), supplierInn: '7703991189' };
    await register({ ...data, isOurCompany: true }, collector).expect(400);
    await register({ ...data, source: 'MAX_WEB' }, collector).expect(400);
    await register({ ...data, companyId: String(namesake) }, collector).expect(404);
    expect(await db().collection('supplyimports').countDocuments({ 'input.sourceId': data.sourceId })).toBe(0);
    for (const [i, change] of [{ issue: 'mismatch' }, { supplierName: 'ООО' }, { supplierName: undefined },
      { supplierInn: '7703991188' }, { lines: [] }, { vatAmount: 19 }, { companyId: undefined },
      { supplierId: String(namesake) }, { supplierInn: '7703991157' }, { supplierInn: '7703991125' }].entries()) {
      const requestData = { ...invoice(30 + i), supplierInn: data.supplierInn, ...change };
      const result = await register(requestData, collector).expect(200);
      expect(result.body.supplierPending).toBe(true);
      expect((await row(result.body.id))?.input.supplierId).toBeUndefined();
    }
    expect(await db().collection('organizations').countDocuments({ inn: { $in: [data.supplierInn, '7703991188'] } })).toBe(0);
  });

  it('C372 · заглушки в названии остаются на сверке без создания организации', async () => {
    const supplierInn = '7703991213';
    const placeholders = ['Нет данных', 'Не указано', ' ООО « НЕТ    ДАННЫХ! » ', 'АО — не  указан.', 'ИП —',
      'Неизвестный поставщик', 'Поставщик не указан', 'Без названия', 'ПАО (Поставщик)', 'ИП «Продавец»',
      'Продавец неизвестен', 'Не распознан', 'Поставщик не распознан', 'Наименование отсутствует',
      'ООО: неизвестно!', 'N/A', 'null', 'undefined'];
    for (const [i, supplierName] of placeholders.entries()) {
      const result = await register({ ...invoice(60 + i), supplierInn, supplierName }, collector).expect(200);
      expect(result.body.supplierPending).toBe(true);
      const saved = await row(result.body.id);
      expect(saved?.input.supplierId).toBeUndefined();
      expect(saved?.businessKey).toBeFalsy();
    }
    expect(await db().collection('organizations').countDocuments({ inn: supplierInn })).toBe(0);
    const valid = { ...invoice(80), supplierInn, supplierName: 'ООО «Поставщик стали»' };
    const accepted = await register(valid, collector).expect(200);
    expect(accepted.body).not.toHaveProperty('supplierPending');
    expect(await db().collection('organizations').countDocuments({ inn: supplierInn, name: valid.supplierName })).toBe(1);
  });

  it('C372 · для прежнего SHA без привязки повтор сохраняет решение, уточнение доступно только администратору', async () => {
    const data = { ...invoice(25), supplierInn: '7703991196' };
    const pending = { ...data, supplierName: undefined };
    const unknown = await register(pending, collector).expect(200);
    expect(unknown.body.supplierPending).toBe(true);
    expect((await register(pending, collector).expect(200)).body).toEqual({ id: unknown.body.id, repeated: true, supplierPending: true });
    await register(data, collector).expect(409);
    const duplicate = { ...data, sourceId: invoice(26).sourceId };
    const other = await register(duplicate, collector).expect(200);
    expect(other.body.supplierPending).toBe(true);
    expect((await row(unknown.body.id))?.input.supplierId).toBeUndefined();
    expect(await db().collection('organizations').countDocuments({ inn: data.supplierInn })).toBe(0);
    const { version } = (await get({ number: data.number })).body.items.find((item: { id: string }) => item.id === unknown.body.id);
    await register({ ...data, version }, collector).expect(403);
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
    expect((await register(duplicate, collector).expect(200)).body).toEqual({ id: other.body.id, repeated: true, supplierPending: true });
    expect((await row(other.body.id))?.input.supplierId).toBeUndefined();
  });

  it('C372 · прежняя квитанция или вложение старого счёта с тем же SHA блокируют создание', async () => {
    const file = new Types.ObjectId();
    await db().collection('photos').insertOne({ _id: file, sha256: invoice(28).sha256 });
    await db().collection('supplyinvoices').insertMany([
      { intakeSourceSha256: invoice(27).sha256, supplierId: namesake, deletedAt: new Date() },
      { fileIds: [file], supplierId: namesake },
    ]);
    for (const n of [27, 28]) {
      const result = await register({ ...invoice(n), supplierInn: '7703991206' }, collector).expect(200);
      expect(result.body.supplierPending).toBe(true);
      expect((await row(result.body.id))?.input.supplierId).toBeUndefined();
    }
    expect(await db().collection('organizations').countDocuments({ inn: '7703991206' })).toBe(0);
  });
});
