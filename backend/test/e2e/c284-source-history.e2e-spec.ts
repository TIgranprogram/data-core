import { Types } from 'mongoose';
import request from 'supertest';
import { businessKey } from '../../src/modules/supply/supply-imports-match';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C284 — оригиналы в истории, подтверждение видов строк и НДС', () => {
  let ctx: TestContext;
  let admin: string, manager: string;
  const payer = new Types.ObjectId(), supplier = new Types.ObjectId();
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const base = '/api/supply/imports';
  const post = (path: string, data: object, actor = admin) =>
    http().post(base + '/' + path).set(authHeader(actor)).send(data);
  const digest = () => String(new Types.ObjectId()).padStart(64, '0');
  const input = (number: string, date = '2026-11-15', titles = ['Доставка']) => ({
    source: 'MAX', sourceId: digest(), sha256: digest(), group: 'Учебная группа', kind: 'incoming-invoice',
    companyId: String(payer), supplierId: String(supplier), number, date, currency: 'RUB',
    amount: titles.length * 122, vatMode: 'included', vatRate: 22, vatAmount: titles.length * 22,
    lines: titles.map(title => ({ title, unit: 'шт', quantity: 2, price: 61, amount: 122 })),
  });
  type Source = ReturnType<typeof input>;
  type Ref = { id: string; version: string };
  const page = async (data: Source, view = 'log') =>
    (await http().get(base).set(authHeader(admin)).query({ view, number: data.number }).expect(200)).body;
  const read = async (data: Source, id: string) => {
    const item = (await page(data)).items.find((row: Ref) => row.id === id);
    expect(item).toBeDefined();
    return item;
  };
  const register = async (data: Source) => read(data, (await post('register', data).expect(200)).body.id);
  const classify = ({ id, version }: Ref, kinds = ['delivery'], actor = admin) =>
    post(id + '/classify', { version, kinds }, actor);
  const archive = ({ id, version }: Ref, actor = admin) =>
    post(id + '/archive-original', { version, confirmOriginal: true }, actor);
  const prepare = async (data: Source, kinds = ['delivery']) => {
    const row = await register(data);
    await classify(row, kinds).expect(200);
    return read(data, row.id);
  };
  const facts = () => Promise.all(['supplyinvoices', 'supplyrequests', 'materials', 'storageitems',
    'stockmovements', 'supplyinvoicepayments', 'supplyimportactionresults'].map(name =>
    db().collection(name).find().sort({ _id: 1 }).toArray()));

  async function invoice(data: Source, header: object = {}, line: object = {}) {
    const invoiceId = new Types.ObjectId();
    await db().collection('supplyinvoices').insertOne({
      _id: invoiceId, status: 'issued', supplierId: supplier, payerCompanyId: payer,
      no: data.number, date: new Date(data.date), currency: data.currency, amount: data.amount, version: 1, ...header,
    });
    await db().collection('supplyrequests').insertMany(data.lines.map(row => ({
      invoiceId, companyId: payer, supplierId: supplier, title: row.title, unit: row.unit,
      qty: row.quantity, priceHint: row.amount, status: 'ordered', ...line,
    })));
    return String(invoiceId);
  }

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const user = { username: 'test-c284-history', password: 'local-history-284' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...user, role: 'manager' }).expect(201);
    manager = (await http().post('/api/auth/login').send(user).expect(200)).body.access;
    await db().collection('organizations').insertMany([
      { _id: payer, inn: '0000000284', name: 'Учебная компания', isOurCompany: true },
      { _id: supplier, inn: '0000000285', name: 'Учебный поставщик', type: ['supplier'] },
    ]);
    await invoice(input('Соседний'));
    await db().collection('storageitems').insertOne({
      materialId: new Types.ObjectId(), warehouseId: new Types.ObjectId(), quantity: 17,
    });
  });
  afterAll(async () => { await ctx?.cleanup(); });

  it.each([['2026-11-15', true], ['2026-11-16', false]] as const)(
    'на %s отметка получения в истории равна %s, документы и остатки неизменны', async (date, received) => {
      const data = input('История-' + date, date, ['Работа', 'Аванс', 'Аренда', 'Доставка']);
      const before = await facts();
      const row = await register(data);
      expect(row).toMatchObject({ canClassify: true, canArchiveOriginal: false });
      const kinds = ['service', 'advance', 'rent', 'delivery'];
      await classify(row, kinds, manager).expect(403);
      await classify(row, ['service']).expect(400);
      await classify(row, [...kinds.slice(1), 'other']).expect(400);
      await archive(row).expect(409);
      await classify(row, kinds).expect(200);
      expect((await classify(row, kinds).expect(200)).body.repeated).toBe(true);
      await classify(row, [...kinds].reverse()).expect(409);
      const ready = await read(data, row.id);
      expect(ready.version).not.toBe(row.version);
      expect(ready.canArchiveOriginal).toBe(true);
      expect(ready.lines.map((l: { kind: string }) => l.kind)).toEqual(kinds);
      await archive(row).expect(409);
      await archive(ready, manager).expect(403);
      for (const confirmOriginal of [undefined, false, 'true']) {
        await post(row.id + '/archive-original', { version: ready.version, confirmOriginal }).expect(400);
      }
      await archive(ready).expect(200);
      expect((await archive(ready).expect(200)).body.repeated).toBe(true);
      const log = await page(data);
      expect(log.counts).toEqual({ all: 0, review: 0, duplicates: 0, log: 1 });
      const saved = log.items[0];
      expect(saved).toMatchObject({ archivedOriginal: true, archivedOriginalId: row.id, historicalReceived: received,
        canClassify: false, canArchiveOriginal: false, linkable: false, retryable: false });
      expect(saved.history).toHaveLength(3);
      expect(saved.history[1]).toMatchObject({ actorName: expect.any(String), date: expect.any(String),
        kinds, result: expect.stringContaining('услуга, аванс, аренда, доставка') });
      expect(saved.history[2].result.includes('Получено')).toBe(received);
      expect((await post('register', data).expect(200)).body).toMatchObject({ id: row.id, repeated: true });
      await post('register', { ...data, version: saved.version, number: 'Изменён' }).expect(409);
      await classify(saved, kinds.map(() => 'goods')).expect(409);
      await post(row.id + '/retry', { version: saved.version }).expect(409);
      const items = [{ id: row.id, version: saved.version }];
      expect((await post('selection', { items }).expect(200)).body.items[0].reason).toBeTruthy();
      const raw = await db().collection('supplyimports').findOne({ _id: new Types.ObjectId(row.id) });
      expect(raw?.input).toEqual(data);
      expect(raw?.invoiceId).toBeUndefined();
      expect(await facts()).toEqual(before);
    });

  it('исправление строки снимает выбор вида и делает прежнее подтверждение недействительным', async () => {
    const data = input('Изменение');
    const ready = await prepare(data);
    const lines = [{ ...data.lines[0], title: 'Аренда' }];
    await post('register', { ...data, lines, version: ready.version }).expect(200);
    const changed = await read(data, ready.id);
    expect(changed.lines[0].kind).toBeFalsy();
    expect(changed.canArchiveOriginal).toBe(false);
    await archive(ready).expect(409);
    await archive(changed).expect(409);
  });

  it.each(['НДС', 'итог', 'количество', 'поставщик'])('%s требует сверки даже после подтверждения вида', async field => {
    const data = input('Ошибка-' + field);
    if (field === 'НДС') data.vatAmount++;
    if (field === 'итог') data.amount++;
    if (field === 'количество') data.lines[0].quantity++;
    if (field === 'поставщик') data.supplierId = String(new Types.ObjectId());
    const row = await prepare(data);
    expect(row.canArchiveOriginal).toBe(false);
    await archive(row).expect(409);
    expect((await page(data, 'review')).items[0].reason).toBeTruthy();
  });

  it('два появления оригинала с разной классификацией требуют сверки, после уточнения гонка даёт один документ', async () => {
    const data = input('Гонка');
    const first = await prepare(data);
    const second = await prepare({ ...data, sourceId: digest() }, ['service']);
    const disputed = await read(data, first.id);
    expect(disputed.canArchiveOriginal).toBe(false);
    await archive(disputed).expect(409);
    await classify(second).expect(200);
    const ready = [await read(data, first.id), await read(data, second.id)];
    const attempts = await Promise.all(ready.map(row => archive(row)));
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = ready[attempts.findIndex(r => r.status === 200)];
    await register({ ...data, sourceId: digest() });
    const log = await page(data);
    expect(log.counts).toEqual({ all: 0, review: 0, duplicates: 0, log: 3 });
    for (const row of log.items) {
      expect(row).toMatchObject({ archivedOriginal: true, archivedOriginalId: winner.id, canArchiveOriginal: false });
    }
    const stored = await db().collection('supplyimports').find({ 'input.sha256': data.sha256, archivedOriginal: true }).toArray();
    expect(stored.map(row => String(row._id))).toEqual([winner.id]);
  });

  it.each(['SHA', 'ключ', 'состав'])('расходится %s у двух появлений, оба остаются на сверке', async field => {
    const data = input('Дубль-' + field);
    const first = await prepare(data);
    const copy = { ...data, sourceId: digest() };
    if (field === 'SHA') copy.sha256 = digest();
    if (field === 'ключ') copy.number += '-2';
    if (field === 'состав') copy.lines = [{ ...data.lines[0], title: 'Другая доставка' }];
    const second = await prepare(copy);
    await archive(first).expect(409);
    const review = await page(data, 'review');
    expect(review.items.map((row: Ref) => row.id).sort()).toEqual([first.id, second.id].sort());
    for (const item of review.items) {
      expect(item.canArchiveOriginal).toBe(false);
      await archive(item).expect(409);
    }
  });

  it('счёт, появившийся после подтверждения оригинала, требует сверки', async () => {
    const data = input('Поздний');
    const item = await prepare(data);
    await archive(item).expect(200);
    const invoiceId = await invoice(data, { vatMode: 'included', vatRate: 22, declaredVatAmount: 22 });
    const conflict = (await page(data, 'review')).items[0];
    expect(conflict).toMatchObject({ id: item.id, linkable: false, existingInvoiceId: invoiceId, reason: expect.any(String) });
    await post(item.id + '/link', { version: conflict.version, invoiceId }).expect(409);
    expect((await page(data, 'all')).total).toBe(0);
  });

  it('не архивирует повторный скан после смены плательщика за пределами доступа', async () => {
    const data = input('Ключ-до-смены');
    const row = await prepare(data);
    expect(row.canArchiveOriginal).toBe(true);
    const foreign = new Types.ObjectId();
    const key = businessKey({ ...data, kind: 'incoming-invoice' });
    expect(key).toBeTruthy();
    await invoice(data, { payerCompanyId: foreign, intakeBusinessKey: key, intakeSourceSha256: digest(), no: 'Другой закрытый номер' });
    const check = await read(data, row.id);
    expect(check.canArchiveOriginal).toBe(false);
    expect(check.existingInvoiceId).toBeUndefined();
    expect(JSON.stringify(check)).not.toContain('Другой закрытый номер');
    expect(JSON.stringify(check)).not.toContain(String(foreign));
    await archive(check).expect(409);
  });

  it('удалённый счёт с тем же SHA блокирует архивирование даже при другом номере', async () => {
    const data = input('По-хешу');
    const ready = await prepare(data);
    await invoice({ ...data, number: 'Другой номер' }, { deletedAt: new Date(), intakeSourceSha256: data.sha256 });
    await archive(ready).expect(409);
    const current = await read(data, ready.id);
    expect(current.canArchiveOriginal).toBe(false);
    await archive(current).expect(409);
  });

  it('привязка без карточек допустима только для точных подтверждённых нескладских строк', async () => {
    const data = input('Виды', undefined, ['Услуга', 'Аванс', 'Аренда', 'Доставка', 'Доставка']);
    const invoiceId = await invoice(data, { vatMode: 'included', vatRate: 22, declaredVatAmount: 110 });
    const before = await facts();
    const row = await prepare(data, ['goods', 'advance', 'rent', 'delivery', 'delivery']);
    const link = ({ id, version }: Ref) => post(id + '/link', { invoiceId, version });
    expect(row.linkable).toBe(false);
    await link(row).expect(409);
    await classify(row, ['service', 'advance', 'rent', 'delivery', 'delivery']).expect(200);
    const ready = await read(data, row.id);
    expect(ready).toMatchObject({ linkable: true, canArchiveOriginal: false, existingInvoiceId: invoiceId });
    await archive(ready).expect(409);
    await link(ready).expect(200);
    expect((await page(data, 'all')).items).toMatchObject([{ id: invoiceId, amount: 610, paidAmount: 0, remainingQty: 10 }]);
    expect(await facts()).toEqual(before);
  });

  it('доска исключает только сверенный MAX до пагинации и подсчётов, таблица и «В работе» его сохраняют', async () => {
    const title = 'Сверкадоски';
    const list = async (q: object = {}, actor = admin) => (await http().get('/api/supply/requests')
      .set(authHeader(actor)).query({ status: 'ordered', basketOrigins: '1', orderedBoard: '1', search: title, ...q }).expect(200)).body;
    const header = { vatMode: 'included', vatRate: 22, declaredVatAmount: 22 };
    const source = (n: string) => input(n, undefined, [title]);
    const seed = async (data: Source, props = {}) => invoice(data, { ...header, ...props }, { invoiceNo: data.number });
    const data = source('110306');
    const target = await seed(data);
    const candidate = await prepare(data);
    const free = await seed(source(''));
    const other = { ...source('5615'), source: 'MAIL' };
    const mail = await seed(other);
    const otherRow = await prepare(other);
    await post(otherRow.id + '/link', { invoiceId: mail, version: otherRow.version }).expect(200);
    expect(await list()).toMatchObject({ total: 3, sum: 366 });
    await post(candidate.id + '/link', { invoiceId: target, version: candidate.version }).expect(200);
    const before = await facts();
    const first = await list({ limit: 1 }), second = await list({ limit: 1, page: 2 });
    expect(first).toMatchObject({ total: 2, sum: 244, counts: { ordered: 2 } });
    expect(second).toMatchObject({ total: 2, sum: 244, counts: { ordered: 2 } });
    expect([first.items[0].invoiceId, second.items[0].invoiceId].sort()).toEqual([mail, free].sort());
    expect(await list({ orderedBoard: '0' })).toMatchObject({ total: 3, sum: 366 });
    const reader = { username: 'test-c284-board', password: 'local-c284-reader' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...reader, role: 'user' }).expect(201);
    const token = (await http().post('/api/auth/login').send(reader).expect(200)).body.access;
    await http().get(base).set(authHeader(token)).expect(403);
    expect(await list({}, token)).toMatchObject({ total: 3 });
    expect(await list({}, manager)).toMatchObject({ total: 2 });
    const badge = (await http().get(base).set(authHeader(admin)).query({ badge: '1' }).expect(200)).body;
    expect(Object.keys(badge)).toEqual(['counts']);
    expect((await page(data, 'all')).items).toMatchObject([{ id: target }]);
    expect(await facts()).toEqual(before);
    const work = (orderInWork: boolean) => http().patch('/api/supply/requests/order-in-work')
      .set(authHeader(admin)).send({ invoiceId: target, orderInWork }).expect(200);
    await work(true);
    expect((await list()).items).toContainEqual(expect.objectContaining({ invoiceId: target, orderInWork: true }));
    await work(false);
    expect(await list()).toMatchObject({ total: 2 });
    await db().collection('supplyrequests').updateOne({ invoiceId: new Types.ObjectId(target) }, { $set: { paid: true } });
    expect(await list({ status: 'paid' })).toMatchObject({ total: 1, sum: 122 });
    await db().collection('supplyrequests').updateOne({ invoiceId: new Types.ObjectId(target) },
      { $set: { paid: false, priceHint: 99 } });
    expect(await list({}, manager)).toMatchObject({ total: 3, sum: 343 });
  });

  it('подтверждение услуги не скрывает удалённую карточку', async () => {
    const data = input('Удалённая карточка', undefined, ['Услуга']);
    const materialId = new Types.ObjectId();
    await db().collection('materials').insertOne({ _id: materialId, name: 'Услуга', deletedAt: new Date() });
    const invoiceId = await invoice(data, { vatMode: 'included', vatRate: 22, declaredVatAmount: 22 }, { materialId });
    const row = await prepare(data, ['service']);
    expect(row).toMatchObject({ linkable: false, historicalLinkable: false, canArchiveOriginal: false });
    await post(row.id + '/link', { invoiceId, version: row.version }).expect(409);
  });

  it('принятый черновик с номером и без НДС требует отдельного подтверждения, налог остаётся только в источнике', async () => {
    const data = input('Черновик', undefined, ['Аренда', 'Доставка']);
    const invoiceId = await invoice(data, { status: 'draft' }, { status: 'received', receivedQty: 2 });
    const before = await facts();
    const row = await prepare(data, ['rent', 'delivery']);
    expect(row).toMatchObject({ historicalLinkable: true, linkable: false, canArchiveOriginal: false });
    const link = { invoiceId, version: row.version };
    await post(row.id + '/link', link).expect(409);
    await post(row.id + '/link', { ...link, historicalVat: true }).expect(200);
    const confirmed = (await page(data, 'all')).items[0];
    expect(confirmed).toMatchObject({ id: invoiceId, status: 'draft', receivedQty: 4, paidAmount: 0,
      originalVat: { mode: 'included', rate: 22, amount: 44 }, vatAmount: null, calculatedVatAmount: null });
    expect((await read(data, row.id)).lines).toEqual(data.lines.map(line => expect.objectContaining(line)));
    const raw = await db().collection('supplyimports').findOne({ invoiceId: new Types.ObjectId(invoiceId) });
    expect(raw?.input).toEqual(data);
    expect(await facts()).toEqual(before);
  });

  it.each(['часть', 'без НДС', 'ноль', 'единица'])('черновик не привязать через исторический НДС при расхождении «%s»', async field => {
    const data = input('Запрет-' + field);
    const invoiceId = await invoice(data, { status: 'draft', ...(field === 'без НДС' ? { vatMode: 'none' } : {}),
      ...(field === 'ноль' ? { declaredVatAmount: 0 } : {}) }, {
      status: 'received', receivedQty: field === 'часть' ? 1 : 2, unit: field === 'единица' ? 'кг' : 'шт',
    });
    const row = await prepare(data);
    expect(row).toMatchObject({ linkable: false, historicalLinkable: false, canArchiveOriginal: false });
    await post(row.id + '/link', { invoiceId, version: row.version, historicalVat: true }).expect(409);
  });
});
