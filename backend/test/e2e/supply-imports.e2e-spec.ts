import { Types } from 'mongoose';
import request from 'supertest';
import { moscowToday } from '../../src/common/moscow-today';
import { businessKey } from '../../src/modules/supply/supply-imports-match';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C284 — реестр и подтверждение происхождения без изменения учёта', () => {
  let ctx: TestContext;
  let admin: string, manager: string;
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const base = '/api/supply/imports';
  const get = (view: string, token = admin) => http().get(base).set(authHeader(token)).query({ view });
  const post = (path: string, body: object, token = admin) => http().post(base + '/' + path).set(authHeader(token)).send(body);
  const payer = new Types.ObjectId(), supplier = new Types.ObjectId(), invoice = new Types.ObjectId(), material = new Types.ObjectId();
  const data = {
    kind: 'incoming-invoice', source: 'MAX', group: 'Группа 1', sourceId: 'a'.repeat(64), sha256: 'b'.repeat(64),
    companyId: String(payer), supplierId: String(supplier), number: 'QA-1', date: '2026-11-30',
    currency: 'RUB', amount: 120, vatMode: 'included', vatRate: 20, vatAmount: 20,
    lines: [{ title: 'Прокладка М8', unit: 'шт', article: 'QA-8', quantity: 2, price: 60, amount: 120 }],
  };
  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const user = { username: 'c284-operator', password: 'local-c284-operator' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...user, role: 'manager', displayName: 'Ирина Проверочная' }).expect(201);
    manager = (await http().post('/api/auth/login').send(user).expect(200)).body.access;
    await ctx.connection.models.SupplyImport.createIndexes();
    await db().collection('organizations').insertMany([
      { _id: payer, inn: '2312308098', name: 'Компания А', isOurCompany: true },
      { _id: supplier, inn: '0107020521', name: 'Завод', type: ['supplier'] },
    ]);
    await db().collection('materials').insertOne({ _id: material, name: 'Прокладка М8', article: 'QA-8' });
    await db().collection('supplyinvoices').insertOne({ _id: invoice, no: data.number, date: new Date(data.date),
      supplierId: supplier, payerCompanyId: payer, currency: 'RUB', amount: 120, status: 'issued',
      vatMode: 'included', vatRate: 20, declaredVatAmount: 20, version: 1 });
    await db().collection('supplyrequests').insertOne({ invoiceId: invoice, companyId: payer, supplierId: supplier,
      materialId: material, title: 'Прокладка М8', unit: 'шт', qty: 2, priceHint: 120, status: 'ordered' });
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it('только назначенный ключ читает журнал MAX и регистрирует источник без правок', async () => {
    const issue = async (access: string) => (await http().post('/api/desktop/pairing-keys').set(authHeader(admin))
      .send({ label: 'ERP', scope: { access }, ttl: '7d', apiBaseUrl: 'http://localhost:3001' }).expect(201)).body;
    const key = await issue('max-invoices'), other = await issue('full');
    const input = { ...data, number: 'QA-MAX', sourceId: '4'.repeat(64), sha256: '5'.repeat(64) };
    try {
      await http().get('/api/desktop/pairing-keys').set(authHeader(key.apiKey)).expect(403);
      await http().post('/api/desktop/pairing-keys').set(authHeader(other.apiKey))
        .send({ scope: { access: 'max-invoices' }, apiBaseUrl: 'http://localhost:3001' }).expect(403);
      await http().get('/api/supply/invoices?limit=1').set(authHeader(key.apiKey)).expect(200);
      await get('log', other.apiKey).expect(403);
      await post('register', input, other.apiKey).expect(403);
      await get('all', key.apiKey).expect(403);
      await post('register', { ...input, source: 'MAIL' }, key.apiKey).expect(403);
      await post('register', { ...input, sha256: undefined }, key.apiKey).expect(403);
      const first = (await post('register', input, key.apiKey).expect(200)).body;
      expect(first.repeated).toBe(false);
      expect((await post('register', input, key.apiKey).expect(200)).body).toMatchObject({ id: first.id, repeated: true });
      await post('register', { ...input, number: 'изменён' }, key.apiKey).expect(409);
      const log = (await get('log', key.apiKey).expect(200)).body;
      expect(log.items).toHaveLength(1);
      expect(log.items[0]).toMatchObject({ sourceId: input.sourceId, sha256: input.sha256, history: [] });
      for (const field of ['existing', 'payment', 'lines', 'paidAmount']) expect(log.items[0]).not.toHaveProperty(field);
      await post('register', { ...input, version: log.items[0].version }, key.apiKey).expect(403);
    } finally {
      await db().collection('supplyimports').deleteOne({ 'input.sourceId': input.sourceId });
    }
  });

  it('отвергает чужой источник, закрытые ссылки, переписку и подмену стороны', async () => {
    await post('register', data, manager).expect(403);
    for (const fields of [{ kind: 'outgoing' }, { message: 'Закрыто' }, { group: 'https://private.test' },
      { fileName: 'C:\\private\\doc.pdf' }, { number: 'max.ru/private' }, { lines: [{ ...data.lines[0], title: 'https://private.test' }] }]) {
      await post('register', { ...data, ...fields }).expect(400);
    }
    await post('register', { ...data, companyId: String(supplier) }).expect(404);
    expect(await db().collection('supplyimports').countDocuments()).toBe(0);
  });

  it('два параллельных оператора, подтверждение одной связи, выбор и повторное чтение', async () => {
    const before = await db().collection('supplyinvoices').findOne({ _id: invoice });
    const row = await db().collection('supplyrequests').findOne({ invoiceId: invoice });
    const saved = await Promise.all([post('register', data), post('register', data)]);
    expect(saved.map(r => [r.status, r.body.message])).toEqual([[200, undefined], [200, undefined]]);
    expect(saved[0].body.id).toBe(saved[1].body.id);
    expect(saved.filter(r => r.body.repeated)).toHaveLength(1);
    const list = (await get('duplicates').expect(200)).body;
    expect(list.counts).toEqual({ all: 0, review: 0, duplicates: 1, log: 1 });
    const item = list.items[0];
    expect(item.existing.lines[0].materialName).toBe('Прокладка М8');
    expect(item.linkable).toBe(true);
    const link = { invoiceId: String(invoice), version: item.version };
    await post(item.id + '/retry', { version: item.version }).expect(409);
    await post(item.id + '/link', { ...link, invoiceId: String(new Types.ObjectId()) }).expect(409);
    const links = await Promise.all([post(item.id + '/link', link), post(item.id + '/link', link)]);
    expect(links.map(r => r.status).sort()).toEqual([200, 409]);
    const all = (await get('all', manager).query({ limit: 1 }).expect(200)).body;
    expect(all.counts).toEqual({ all: 1, review: 0, duplicates: 0, log: 1 });
    expect(all.items[0]).toMatchObject({ id: String(invoice), balance: 120, remainingQty: 2 });
    const selection = (await get('all').query({ selection: '1' }).expect(200)).body.items;
    expect(selection).toEqual([{ id: String(invoice), version: all.items[0].version }]);
    expect((await post('selection', { items: selection }).expect(200)).body.items[0].lines).toHaveLength(1);
    expect(await db().collection('supplyinvoices').findOne({ _id: invoice })).toEqual(before);
    expect(await db().collection('supplyrequests').findOne({ invoiceId: invoice })).toEqual(row);
    expect(await db().collection('supplyinvoicepayments').countDocuments()).toBe(0);
    expect((await post('register', data).expect(200)).body.repeated).toBe(true);
  });

  it('пробелы и пропуски видны в журнале, повтор доступен только при неудачном поиске', async () => {
    const queued = { ...data, sourceId: 'c'.repeat(64), sha256: 'd'.repeat(64), number: 'QA-2' };
    const { id } = (await post('register', queued).expect(200)).body;
    const row = (await get('review').query({ number: 'QA-2' }).expect(200)).body.items[0];
    expect(row.retryable).toBe(true);
    await post(id + '/retry', { version: row.version }).expect(200);
    await post(id + '/retry', { version: row.version }).expect(409);
    const gap = { kind: data.kind, source: data.source, sourceId: 'e'.repeat(64), group: data.group,
      issue: 'gap', periodFrom: '2026-11-01', periodTo: '2026-11-19' };
    await post('register', gap).expect(200);
    const log = (await get('log').query({ from: '2026-11-05', to: '2026-11-08' }).expect(200)).body;
    expect(log.items).toHaveLength(1);
    expect(log.items[0]).toMatchObject({ periodFrom: gap.periodFrom, retryable: false });
    expect((await get('log', manager).query({ to: '2026-11-08' }).expect(200)).body.total).toBe(0);
  });

  it('спорная старая оплата не проходит в ранее подготовленный приход, в журнале только видимые авторы', async () => {
    await http().put('/api/feature-flags/c265.supply.receive.api').set(authHeader(admin)).send({ enabledByDefault: true }).expect(200);
    const warehouseId = (await http().get('/api/stock/warehouses').set(authHeader(admin)).expect(200)).body.defaultId;
    const users = db().collection('users');
    const author = await users.findOne({ username: 'c284-operator' });
    const row = await db().collection('supplyrequests').findOne({ invoiceId: invoice });
    const info = await db().collection('supplyinvoices').findOne({ _id: invoice });
    const read = async (view: string) => (await get(view, manager).query({ number: data.number }).expect(200)).body;
    await db().collection('supplyimportactionresults').insertMany([
      { invoiceId: String(invoice), actor: String(author!._id), date: new Date(), action: 'payment', ok: true },
      { invoiceId: String(new Types.ObjectId()), actor: String(author!._id), date: new Date(), action: 'direct', ok: true },
    ]);
    const visible = (await read('all')).items[0];
    const verifyHistory = (item: { history: object[] }) => {
      expect(item.history).toContainEqual(expect.objectContaining({ result: 'Оплата выполнена', actorName: 'Ирина Проверочная' }));
      expect(JSON.stringify(item.history)).not.toMatch(/"actor":|username|c284-operator|Прямая поставка|email|password|isOwner/);
    };
    verifyHistory(visible);
    const choice = { id: visible.id, version: visible.version, lines: [{ id: visible.lines[0].id, quantity: 1 }] };
    const plan = (await post('preview', { action: 'stock', date: moscowToday(), warehouseId, items: [choice] }).expect(200)).body;
    expect(plan.items[0].reason).toBeUndefined();
    try {
      await db().collection('supplyinvoices').updateOne({ _id: invoice }, { $set: { status: 'paid',
        paymentSnapshot: { amount: 120, lines: [{ requestId: row!._id, lineAmount: 110 }] } } });
      expect((await read('all')).total).toBe(0);
      const review = (await read('review')).items[0];
      expect(review.reason).toMatch(/Старая оплата/);
      verifyHistory(review);
      verifyHistory((await read('log')).items[0]);
      const rejected = (await post('confirm', { token: plan.token }).expect(200)).body.items[0];
      expect(rejected).toMatchObject({ ok: false, reason: expect.stringMatching(/сверки/) });
      expect(await db().collection('stockmovements').countDocuments()).toBe(0);
      expect(await db().collection('supplyrequests').findOne({ _id: row!._id })).toEqual(row);
      await db().collection('supplyinvoices').updateOne({ _id: invoice }, {
        $unset: { paymentSnapshot: 1 }, $set: { reconciliationRequired: true, reconciliationReason: 'Сверка старой оплаты' },
      });
      expect((await read('review')).items[0].reason).toMatch(/Сверка старой оплаты/);
      await db().collection('supplyrequests').updateOne({ _id: row!._id }, { $set: { companyId: new Types.ObjectId() } });
      expect((await read('log')).items).toEqual([]);
      expect((await read('review')).items).toEqual([]);
      await db().collection('supplyrequests').replaceOne({ _id: row!._id }, row!);
      await db().collection('supplyinvoices').updateOne({ _id: invoice }, { $set: { payerCompanyId: new Types.ObjectId() } });
      expect((await read('log')).items).toEqual([]);
      expect((await read('review')).items).toEqual([]);
      await users.updateOne({ _id: author!._id }, { $set: { role: 'user' } });
      await get('log', manager).expect(403);
      await http().get(base).set(authHeader(manager)).query({ badge: '1' }).expect(403);
    } finally {
      await users.updateOne({ _id: author!._id }, { $set: { role: 'manager' } });
      await db().collection('supplyrequests').replaceOne({ _id: row!._id }, row!);
      await db().collection('supplyinvoices').replaceOne({ _id: invoice }, info!);
    }
  });

  it('счётчик совпадает со списком за границей порции и не отдаёт записи', async () => {
    const invoices = [], requests = [], imports = [];
    for (let i = 0; i < 70; i++) {
      const invoiceId = new Types.ObjectId();
      const input = { ...data, kind: 'incoming-invoice' as const, number: 'Партия-' + i,
        sourceId: String(invoiceId).padStart(64, '0'), sha256: String(invoiceId).padStart(64, '1') };
      invoices.push({ _id: invoiceId, no: input.number, date: new Date(input.date), supplierId: supplier, payerCompanyId: payer,
        currency: 'RUB', amount: 120, status: 'issued', vatMode: 'included', vatRate: 20, declaredVatAmount: 20 });
      requests.push({ invoiceId, companyId: payer, supplierId: supplier, materialId: material, title: 'Прокладка М8',
        unit: 'шт', qty: 2, priceHint: 120, status: 'ordered' });
      imports.push({ invoiceId, input, businessKey: businessKey(input), sourceKey: input.sourceId, history: [], createdAt: new Date() });
    }
    await db().collection('supplyinvoices').insertMany(invoices);
    await db().collection('supplyrequests').insertMany(requests);
    await db().collection('supplyimports').insertMany(imports);
    const total = (await get('all').query({ limit: 1 }).expect(200)).body.total;
    expect(total).toBeGreaterThan(64);
    const badge = () => http().get(base).set(authHeader(admin)).query({ badge: '1' }).expect(200);
    expect((await badge()).body).toEqual({ counts: { all: total } });
    await db().collection('supplyrequests').updateOne({ invoiceId: invoices[69]._id }, { $set: { priceHint: 300 } });
    expect((await badge()).body).toEqual({ counts: { all: total - 1 } });
    await get('all').query({ badge: '1' }).expect(400);
  });

  it('повтор POST с прежним Idempotency-Key проверяет видимость счёта заново', async () => {
    // Перед чтением snapshot ждём подтверждения прямых записей фикстуры большинством реплики.
    const fixtureWrite = { writeConcern: { w: 'majority', j: true } } as const;
    const invoiceId = new Types.ObjectId();
    const input = { ...data, number: 'QA-KEY', sourceId: '4'.repeat(64), sha256: '5'.repeat(64) };
    const register = () => post('register', input).set('Idempotency-Key', 'qa-key-register');
    const { id } = (await register().expect(200)).body;
    const search = (await get('review').query({ number: input.number }).expect(200)).body.items[0];
    const retry = () => post(id + '/retry', { version: search.version }, manager).set('Idempotency-Key', 'qa-key-retry');
    await retry().expect(200);
    await db().collection('supplyinvoices').insertOne({ _id: invoiceId, no: input.number, date: new Date(input.date),
      supplierId: supplier, payerCompanyId: payer, currency: 'RUB', amount: 120, status: 'issued',
      vatMode: 'included', vatRate: 20, declaredVatAmount: 20, version: 1 }, fixtureWrite);
    await db().collection('supplyrequests').insertOne({ invoiceId, companyId: payer, supplierId: supplier,
      materialId: material, title: 'Прокладка М8', unit: 'шт', qty: 2, priceHint: 120, status: 'ordered' }, fixtureWrite);
    const match = (await get('duplicates', manager).query({ number: input.number }).expect(200)).body.items[0];
    expect(match.id).toBe(id);
    const link = () => post(id + '/link', { invoiceId: String(invoiceId), version: match.version }, manager)
      .set('Idempotency-Key', 'qa-key-link');
    await link().expect(200);
    const items = (await get('all', manager).query({ number: input.number, selection: '1' }).expect(200)).body.items;
    const select = () => post('selection', { items }, manager).set('Idempotency-Key', 'qa-key-selection').expect(200);
    expect((await select()).body.items[0].lines).toHaveLength(1);
    const moved = await db().collection('supplyrequests').updateOne({ invoiceId }, { $set: { companyId: new Types.ObjectId() } }, fixtureWrite);
    expect(moved).toMatchObject({ matchedCount: 1, modifiedCount: 1 });
    expect((await select()).body.items).toEqual([{ ...items[0], reason: expect.stringMatching(/недоступен/) }]);
    await link().expect(404);
    await retry().expect(404);
    expect((await db().collection('supplyimports').findOne({ invoiceId }))?.history).toHaveLength(3);
    await db().collection('organizations').updateOne({ _id: payer }, { $set: { isOurCompany: false } }, fixtureWrite);
    try {
      await register().expect(404);
    } finally {
      await db().collection('organizations').updateOne({ _id: payer }, { $set: { isOurCompany: true } }, fixtureWrite);
    }
  });
});
