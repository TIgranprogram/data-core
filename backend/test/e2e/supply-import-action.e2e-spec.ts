import { Types } from 'mongoose';
import request from 'supertest';
import { moscowToday } from '../../src/common/moscow-today';
import { businessKey, type ImportInvoice } from '../../src/modules/supply/supply-imports-match';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C284 — подтверждение набора импортированных счетов', () => {
  let ctx: TestContext;
  let admin: string, manager: string, observer: string, warehouseId: string;
  const payer = new Types.ObjectId(), supplier = new Types.ObjectId();
  const url = '/api/supply/imports';
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const post = (path: string, data: object, actor = admin) => http().post(url + '/' + path).set(authHeader(actor)).send(data);
  const preview = (data: object) => post('preview', data).expect(200).then(r => r.body);
  const confirm = (token: string) => post('confirm', { token }).expect(200).then(r => r.body.items);
  const date = moscowToday();
  const payment = { action: 'payment', date, basis: 'Учебная выписка 5' };
  const direct = { action: 'direct', date, directCostCenter: 'smr', destination: 'Учебная площадка' };
  const stock = () => ({ action: 'stock', date, warehouseId });
  const selected = ({ id, version }: ImportInvoice) => ({ id, version });
  const reread = async (id: string) => {
    const { body } = await http().get(url).set(authHeader(admin)).expect(200);
    const row = body.items.find((x: ImportInvoice) => x.id === id);
    expect(row).toBeDefined();
    return row as ImportInvoice;
  };

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const login = async (role: string) => {
      const credentials = { username: 'test-import-' + role, password: 'c284-test-separate' };
      await http().post('/api/admin/users').set(authHeader(admin)).send({ ...credentials, role }).expect(201);
      return (await http().post('/api/auth/login').send(credentials).expect(200)).body.access as string;
    };
    manager = await login('manager');
    observer = await login('user');
    await db().collection('organizations').insertMany([
      { _id: payer, inn: '0000000284', name: 'Учебный плательщик', isOurCompany: true },
      { _id: supplier, inn: '0000000285', name: 'Учебный поставщик', type: 'supplier' },
    ]);
    await http().put('/api/feature-flags/c265.supply.receive.api').set(authHeader(admin)).send({ enabledByDefault: true }).expect(200);
    warehouseId = (await http().get('/api/stock/warehouses').set(authHeader(admin)).expect(200)).body.defaultId;
  });

  afterAll(async () => { await ctx?.cleanup(); });

  let next = 0;
  async function seed(number = 'Учебный-' + (++next)) {
    const invoiceId = new Types.ObjectId();
    const lines = [92, 84, 84].map((quantity, i) => ({
      title: number + '-позиция-' + i, unit: 'шт', quantity, price: 650, amount: 650 * quantity,
    }));
    const rows = lines.map((line, i) => ({
      _id: new Types.ObjectId(), num: 90000 + next * 10 + i, invoiceId, materialId: new Types.ObjectId(),
      supplierId: supplier, companyId: payer, status: 'ordered', paid: false, title: line.title,
      qty: line.quantity, unit: line.unit, priceHint: line.amount, updatedAt: new Date(),
    }));
    await db().collection('materials').insertMany(rows.map(r => ({ _id: r.materialId, name: r.title, unit: r.unit, isActive: true })));
    await db().collection('supplyrequests').insertMany(rows);
    await db().collection('supplyinvoices').insertOne({
      _id: invoiceId, status: 'issued', supplierId: supplier, payerCompanyId: payer,
      no: number, date: new Date(date), currency: 'RUB', amount: 169000, vatMode: 'none', version: 1,
    });
    const input = {
      kind: 'incoming-invoice' as const, source: 'MAX', group: 'Учебная группа', sourceId: String(invoiceId).padStart(64, '0'),
      sha256: String(invoiceId).padStart(64, '1'), companyId: String(payer), supplierId: String(supplier),
      number, date, currency: 'RUB', amount: 169000, vatMode: 'none', lines,
    };
    await db().collection('supplyimports').insertOne({ invoiceId, input, businessKey: businessKey(input),
      sourceKey: input.sourceId, history: [], createdAt: new Date() });
    return reread(String(invoiceId));
  }

  it('исторический счёт после оплаты и приёмки: НДС закрыт, привязка товара не проводит движения', async () => {
    const inv = await seed('30/11-02'), neighbour = await seed();
    const invoiceId = new Types.ObjectId(inv.id);
    await db().collection('supplyinvoices').updateOne({ _id: invoiceId }, { $set: { status: 'paid' }, $unset: { vatMode: 1 } });
    const requests = db().collection('supplyrequests');
    const original = await requests.find({ invoiceId }).sort({ _id: 1 }).toArray();
    for (const row of original) await requests.updateOne({ _id: row._id }, {
      $set: { status: 'received', paid: true, receivedQty: row.qty }, $unset: { materialId: 1 },
    });
    await db().collection('supplyimports').updateOne({ invoiceId }, {
      $unset: { invoiceId: 1 }, $set: { 'input.vatMode': 'included', 'input.vatRate': 22, 'input.vatAmount': 30475.41 },
    });
    const review = async () => {
      const { body } = await http().get(url + '?view=review').set(authHeader(admin)).expect(200);
      const item = body.items.find((r: { existingInvoiceId: string }) => r.existingInvoiceId === inv.id);
      expect(item).toMatchObject({ linkable: false, paidAmount: 169000, receivedQty: 260, remainingQty: 0 });
      expect(item.reason).toMatch(/НДС/);
      expect(item.reason).not.toContain('Позиции не совпадают');
      return item;
    };
    const pending = await review();
    expect(pending.reason).toContain('номенклатуры');
    expect(pending.historicalLinkable).toBe(false);
    const path = pending.id + '/link';
    const link = (version: string) => ({ invoiceId: inv.id, version, historicalVat: true });
    await post(path, link(pending.version)).expect(409);
    await db().collection('storageitems').insertMany(original.map(row => ({
      materialId: row.materialId, warehouseId: new Types.ObjectId(warehouseId), quantity: row.qty,
    })));
    const facts = () => Promise.all(['stockmovements', 'storageitems', 'supplyinvoicepayments'].map(c => db().collection(c).find().toArray()));
    const before = await facts();
    const tax = { vatMode: 'included', vatRate: 22, declaredVatAmount: 30475.41 };
    const refusal = await http().patch('/api/supply/invoices/' + inv.id).set(authHeader(admin)).send(tax).expect(400);
    expect(JSON.stringify(refusal.body)).toMatch(/приёмк/);
    for (const row of original) {
      await http().patch('/api/supply/requests/' + row._id).set(authHeader(admin))
        .send({ materialId: String(row.materialId) }).expect(200);
      expect(await requests.findOne({ _id: row._id })).toMatchObject({
        materialId: row.materialId, qty: row.qty, paid: true, status: 'received', receivedQty: row.qty, invoiceId,
      });
    }
    const ready = await review();
    expect(ready.reason).not.toContain('номенклатуры');
    expect(ready.historicalLinkable).toBe(true);
    const documents = () => Promise.all(['supplyinvoices', 'supplyrequests', 'materials'].map(c =>
      db().collection(c).find().sort({ _id: 1 }).toArray()));
    const approved = await documents();
    await post(path, link(pending.version)).expect(409);
    await post(path, link(ready.version), observer).expect(403);
    await post(path, { ...link(ready.version), invoiceId: neighbour.id }).expect(409);
    await post(path, { version: ready.version, invoiceId: inv.id }).expect(409);
    await post(path, { ...link(ready.version), historicalVat: 'true' }).expect(400);
    const attempts = await Promise.all([post(path, link(ready.version)), post(path, link(ready.version))]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    await post(path, link(ready.version)).expect(409);
    const originalVat = { mode: 'included', rate: 22, amount: 30475.41 };
    const confirmed = await reread(inv.id);
    expect(confirmed).toMatchObject({ originalVat, vatAmount: null, calculatedVatAmount: null,
      paidAmount: 169000, receivedQty: 260, remainingQty: 0 });
    expect(confirmed.lines.every(row => row.vat == null && row.vatMode == null && row.vatRate == null)).toBe(true);
    const log = await http().get(url).query({ view: 'log', number: '30/11-02' }).set(authHeader(admin)).expect(200);
    expect(log.body.items).toHaveLength(1);
    expect(log.body.items[0]).toMatchObject({ originalVat, historicalLinkable: false, existingInvoiceId: inv.id });
    const saved = await db().collection('supplyimports').findOne({ invoiceId });
    expect(saved?.history).toHaveLength(1);
    expect(saved?.input.lines.every((line: object) => !('vat' in line))).toBe(true);
    expect(await reread(neighbour.id)).toEqual(neighbour);
    expect(await facts()).toEqual(before);
    expect(await documents()).toEqual(approved);
  });

  it('пилот 169000, смешанный выбор, два одновременных запуска и повтор оставляют один частичный платёж', async () => {
    const inv = await seed('30/11-02-PAY'), other = await seed();
    const body = { ...payment, items: [{ ...selected(inv), amount: 50000 }, { ...selected(other), amount: 170000 }] };
    const plan = await preview(body);
    expect(plan.totals).toEqual([expect.objectContaining({ amount: 50000, currency: 'RUB', companyId: String(payer) })]);
    expect(plan.items[1].reason).toMatch(/остаток/);
    const later = await seed();
    const answers = await Promise.all([confirm(plan.token), confirm(plan.token)]);
    expect(answers[0]).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: false })]);
    expect(answers[1]).toEqual(answers[0]);
    expect(await confirm(plan.token)).toEqual(answers[0]);
    expect(await reread(inv.id)).toMatchObject({ paidAmount: 50000, balance: 119000, receivedQty: 0 });
    for (const neighbor of [other, later]) expect(await reread(neighbor.id)).toMatchObject({ version: neighbor.version, paidAmount: 0 });
    expect(await db().collection('supplyinvoicepayments').countDocuments()).toBe(1);
    expect(await db().collection('supplyimportactionresults').countDocuments({ invoiceId: inv.id, ok: true, actor: { $exists: true } })).toBe(1);
    expect((await preview(body)).items[0].reason).toMatch(/изменился/);
  });

  it('права, владелец подтверждения, запрет подмены набора, повторный id и изменённая строка', async () => {
    const inv = await seed();
    const item = { ...selected(inv), amount: 100 };
    const cmd = { ...payment, items: [item] };
    await post('preview', cmd, observer).expect(403);
    await post('preview', { ...cmd, items: [item, item] }).expect(400);
    const { token } = await preview(cmd);
    await post('confirm', { token, items: [] }).expect(400);
    await post('confirm', { token }, manager).expect(404);
    await post('confirm', { token }, observer).expect(403);
    await db().collection('supplyrequests').updateOne({ _id: new Types.ObjectId(inv.lines[0].id) }, { $inc: { receivedQty: 2, qty: -2 } });
    expect((await confirm(token))[0]).toMatchObject({ ok: false, reason: expect.stringMatching(/изменился/) });
    expect((await reread(inv.id)).paidAmount).toBe(0);
  });

  it('приход двух строк на основной склад, повтор, превышение остатка, частичная и прямая приёмка отдельно', async () => {
    const inv = await seed();
    const [a, b, c] = inv.lines;
    const choice = { ...selected(inv), lines: [{ id: a.id, quantity: 12 }, { id: b.id, quantity: 84 }] };
    await post('preview', { ...stock(), warehouseId: String(new Types.ObjectId()), items: [choice] }).expect(409);
    const { token } = await preview({ ...stock(), items: [choice] });
    const twice = await Promise.all([confirm(token), confirm(token)]);
    for (const response of twice) expect(response).toEqual([{ id: inv.id, ok: true }]);
    const current = await reread(inv.id);
    expect(current).toMatchObject({ remainingQty: 164, receivedQty: 96, paidAmount: 0 });
    const extra = { ...selected(current), lines: [{ id: a.id, quantity: 81 }] };
    expect((await preview({ ...stock(), items: [extra] })).items[0].reason).toMatch(/остаток/);
    const partial = { ...selected(current), lines: [{ id: a.id, quantity: 80 }] };
    expect((await preview({ ...direct, items: [partial] })).items[0].reason).toMatch(/целую/);
    const plan = await preview({ ...direct, items: [{ ...selected(current), lines: [{ id: c.id, quantity: 84 }] }] });
    expect(await confirm(plan.token)).toEqual([{ id: inv.id, ok: true }]);
    expect(await confirm(plan.token)).toEqual([{ id: inv.id, ok: true }]);
    expect(await reread(inv.id)).toMatchObject({ remainingQty: 80, receivedQty: 180, paidAmount: 0 });
    expect(await db().collection('supplyrequests').findOne({ _id: new Types.ObjectId(c.id) })).toMatchObject({ receivedTo: 'direct', costObject: direct.destination });
    expect(await db().collection('stockmovements').countDocuments()).toBe(2);
    expect(await db().collection('storageitems').findOne({ materialId: new Types.ObjectId(a.materialId) })).toMatchObject({ quantity: 12 });
    expect(await db().collection('storageitems').findOne({ materialId: new Types.ObjectId(c.materialId) })).toBeNull();
  });

  it('ошибка единицы второй строки откатывает первую, остатки и успешную квитанцию', async () => {
    const inv = await seed();
    const [a, b] = inv.lines;
    const plan = await preview({ ...stock(), items: [{ ...selected(inv), lines: [a,b].map(l => ({ id: l.id, quantity: 1 })) }] });
    await db().collection('materials').updateOne({ _id: new Types.ObjectId(b.materialId) }, { $set: { unit: 'кг' } });
    const answer = await confirm(plan.token);
    expect(answer[0]).toMatchObject({ ok: false, reason: expect.stringMatching(/единиц/i) });
    expect(await confirm(plan.token)).toEqual(answer);
    expect(await reread(inv.id)).toMatchObject({ receivedQty: 0, version: inv.version });
    expect(await db().collection('stockmovements').countDocuments({ documentRef: 'SupplyRequest:' + a.id })).toBe(0);
    expect(await db().collection('storageitems').findOne({ materialId: new Types.ObjectId(a.materialId) })).toBeNull();
    expect(await db().collection('supplyimportactionresults').countDocuments({ invoiceId: inv.id, ok: true })).toBe(0);
  });

  it('запрещённая отмена не удаляет счёт и не отвязывает строки', async () => {
    const inv = await seed();
    const plan = await preview({ action: 'cancel', reason: 'Учебная отмена', items: [selected(inv)] });
    expect(plan.items[0].reason).toMatch(/недоступна/);
    expect((await confirm(plan.token))[0].ok).toBe(false);
    expect(await reread(inv.id)).toMatchObject({ version: inv.version, status: 'issued' });
  });

  it('два независимых предпросмотра версии не проводят две оплаты, последующий платёж гасит только остаток', async () => {
    const inv = await seed();
    const body = { ...payment, items: [{ ...selected(inv), amount: 50 }] };
    const plans = await Promise.all([preview(body), preview(body)]);
    const answers = await Promise.all(plans.map(plan => confirm(plan.token)));
    expect(answers.map(rows => rows[0].ok).sort()).toEqual([false, true]);
    const current = await reread(inv.id);
    expect(current).toMatchObject({ balance: 168950, receivedQty: 0 });
    const plan = await preview({ ...payment, items: [{ ...selected(current), amount: current.balance }] });
    expect(await confirm(plan.token)).toEqual([{ id: inv.id, ok: true }]);
    expect(await reread(inv.id)).toMatchObject({ balance: 0, paidAmount: 169000, receivedQty: 0 });
    expect(await db().collection('supplyinvoicepayments').countDocuments({ invoiceId: new Types.ObjectId(inv.id) })).toBe(2);
  });

  it('потеря доступа к складу после предпросмотра блокирует движение в транзакции', async () => {
    const inv = await seed();
    const lines = [{ id: inv.lines[0].id, quantity: 1 }];
    const cmd = { ...stock(), items: [{ ...selected(inv), lines }] };
    const { token } = (await post('preview', cmd, manager).expect(200)).body;
    const warehouse = { _id: new Types.ObjectId(warehouseId) };
    await db().collection('warehouses').updateOne(warehouse, { $set: { roleIds: [new Types.ObjectId()] } });
    try {
      const answer = (await post('confirm', { token }, manager).expect(200)).body;
      expect(answer.items[0]).toMatchObject({ ok: false, reason: expect.stringMatching(/доступа/) });
      expect(await reread(inv.id)).toMatchObject({ receivedQty: 0, version: inv.version });
    } finally {
      await db().collection('warehouses').updateOne(warehouse, { $set: { roleIds: [] } });
    }
  });
});
