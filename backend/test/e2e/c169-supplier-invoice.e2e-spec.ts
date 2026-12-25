import { createHash } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { Types } from 'mongoose';
import request from 'supertest';
import { MaterialService } from '../../src/modules/material/material.service';
import { SUPPLY_INTAKE_INDEXES } from '../../src/modules/supply/supply-invoice.schema';
import type { SupplyInvoiceIntakeDto } from '../../src/modules/supply/dto-invoice-intake';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const intake = '/api/supply/invoices/intake';
const invoicePath = '/api/supply/invoices/';
const date = '2026-11-20';

describe('C169 — атомарный импорт нового счёта поставщика', () => {
  let ctx: TestContext | undefined;
  let folder = '';
  let oldUpload: string | undefined;
  let admin = '';
  let manager = '';
  let supplierId = '';
  let payerCompanyId = '';
  const db = () => ctx!.connection.db!;
  const http = () => request(ctx!.app.getHttpServer());
  const post = (data: SupplyInvoiceIntakeDto | object, token = manager) => http().post(intake).set(authHeader(token)).send(data);
  const read = (uid: string, token = manager) => http().get(intake + '/' + uid).set(authHeader(token));
  const pdfOf = (uid: string) => Buffer.from(`%PDF-1.4\nПервичка ${uid}\n%%EOF`);
  const payloadOf = async (uid: string) => {
    const pdf = pdfOf(uid);
    const sourceSha256 = createHash('sha256').update(pdf).digest('hex');
    const source = (await http().post('/api/photos/intake/source-' + uid).set(authHeader(manager))
      .query({ sha256: sourceSha256 }).attach('file', pdf, { filename: 'invoice.pdf', contentType: 'application/pdf' }).expect(200)).body;
    const data: SupplyInvoiceIntakeDto = {
      uid, sourceSha256, fileId: source.fileId, supplierId, payerCompanyId, no: uid + '/Б', date,
      currency: 'RUB', gross: 120, vatMode: 'excluded', vatRate: 20, vatAmount: 20,
      lines: [
        { rowKey: 'a', title: 'Первый лист из счёта', qty: 2, unit: 'м²', unitPrice: 40, amount: 80 },
        { rowKey: 'b', title: 'Упаковка из счёта', qty: 1, unit: 'шт', unitPrice: 20, amount: 20 },
      ],
    };
    return { data, source, pdf };
  };

  beforeAll(async () => {
    oldUpload = process.env.UPLOAD_DIR;
    folder = await mkdtemp(join(tmpdir(), 'c169-supplier-e2e-'));
    process.env.UPLOAD_DIR = folder;
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const user = { username: 'c169-supplier-manager', password: 'c169-local-test-password' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...user, role: 'manager' }).expect(201);
    manager = (await http().post('/api/auth/login').send(user).expect(200)).body.access;
    const parties = await db().collection('organizations').insertMany([
      { name: 'Склад поставщика QA', shortName: 'Поставщик QA', type: ['supplier'], inn: '0107020521', deletedAt: null },
      { name: 'Наша компания QA', isOurCompany: true, inn: '2312308098', deletedAt: null },
    ]);
    supplierId = String(parties.insertedIds[0]);
    payerCompanyId = String(parties.insertedIds[1]);
    for (const name of ['Photo', 'SupplyInvoice', 'SupplyRequest', 'Counter']) await ctx.connection.models[name].createIndexes();
  });

  afterAll(async () => {
    await ctx?.cleanup();
    if (oldUpload === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = oldUpload;
    if (folder.startsWith(join(tmpdir(), 'c169-supplier-e2e-'))) await rm(folder, { recursive: true, force: true });
  });

  const maxInput = (data: SupplyInvoiceIntakeDto) => ({
    kind: 'incoming-invoice', source: 'MAX_WEB', group: 'Группа',
    sourceId: createHash('sha256').update(JSON.stringify(['MAX_WEB', 'Группа', data.sourceSha256])).digest('hex'),
    sha256: data.sourceSha256, supplierId, companyId: payerCompanyId, number: data.no, date,
    amount: data.gross, currency: data.currency, vatMode: data.vatMode, vatRate: data.vatRate, vatAmount: data.vatAmount,
    lines: data.lines.map(l => ({ title: l.title, unit: l.unit, price: l.unitPrice, amount: l.amount, quantity: l.qty })),
  });

  it('ключ MAX требует собственный оригинал, запись источника и совпадение строк', async () => {
    const key = (await http().post('/api/desktop/pairing-keys').set(authHeader(admin))
      .send({ label: 'MAX', scope: { access: 'max-invoices' }, ttl: '7d', apiBaseUrl: 'http://localhost:3001' }).expect(201)).body.apiKey;
    const { data, pdf } = await payloadOf('qa-max-367');
    data.uid = 'max-' + data.sourceSha256;
    const saved = (await http().post('/api/photos/intake/' + data.uid).set(authHeader(key))
      .query({ sha256: data.sourceSha256 }).attach('file', pdf, { filename: 'invoice.pdf', contentType: 'application/pdf' }).expect(200)).body;
    await http().get('/api/photos/' + saved.fileId).set(authHeader(key)).expect(403);
    data.fileId = saved.fileId;
    await post(data, key).expect(403);
    const input = maxInput(data);
    await http().post('/api/supply/imports/register').set(authHeader(key)).send({ ...input, group: 'Другая' }).expect(400);
    await http().post('/api/supply/imports/register').set(authHeader(key)).send(input).expect(200);
    await post({ ...data, lines: data.lines.map(l => ({ ...l, title: 'подмена' })) }, key).expect(403);
    const first = (await post(data, key).expect(200)).body;
    expect((await post(data, key).expect(200)).body).toEqual(first);
    await http().post(invoicePath + first.invoiceId + '/pay').set(authHeader(key)).send({}).expect(403);
    await http().patch('/api/supply/requests/order-in-work').set(authHeader(key))
      .send({ invoiceId: first.invoiceId, orderInWork: true }).expect(403);
    await http().post('/api/supply/imports/' + first.invoiceId + '/confirm-order').set(authHeader(key))
      .send({ version: '0'.repeat(64) }).expect(403);
    const board = await http().get('/api/supply/requests').set(authHeader(admin))
      .query({ status: 'ordered', orderedBoard: '1', search: data.no }).expect(200);
    expect(board.body.total).toBe(0);
    expect((await read(data.uid, key).expect(200)).body).toEqual(first);
  });

  it('C368 — MAX_WEB до подтверждения остаётся в импорте, при переводе не меняет оплату и приёмку', async () => {
    const search = 'Сверкаприходамакс';
    const board = async (token = admin, page = 1) => (await http().get('/api/supply/requests').set(authHeader(token))
      .query({ status: 'ordered', orderedBoard: '1', basketOrigins: '1', search, limit: 1, page }).expect(200)).body;
    const seed = async (name: string, prefix: string) => {
      const { data } = await payloadOf(name);
      data.uid = prefix + data.sourceSha256;
      for (const line of data.lines) line.title = search + ' ' + line.title;
      const receipt = (await post(data).expect(200)).body;
      return { data, receipt };
    };
    // В офисе оригиналы были приняты раньше регистрации в журнале MAX_WEB.
    const ordinary = await seed('c368-1', 'c169-');
    const target = await seed('c368-2', 'c169-');
    const archive = await seed('c368-3', 'maxfile-');
    for (const doc of [target, archive]) {
      const source = maxInput(doc.data);
      // Артикул есть в файле поставщика, а номенклатура к строке ещё не подобрана.
      if (doc === target) Object.assign(source.lines[0], { article: 'QA-917' });
      await http().post('/api/supply/imports/register').set(authHeader(admin)).send(source).expect(200);
    }
    const profile = { username: 'reader-c368', password: 'local-reader-c368' };
    await http().post('/api/admin/users').set(authHeader(admin)).send({ ...profile, role: 'user' }).expect(201);
    const reader = (await http().post('/api/auth/login').send(profile).expect(200)).body.access;
    const imports = '/api/supply/imports';
    await http().get(imports).set(authHeader(reader)).expect(403);
    expect(await board(reader)).toMatchObject({ total: 2, items: [{ invoiceId: ordinary.receipt.invoiceId }] });
    type Imported = { id: string; invoiceId?: string; version: string; pendingMaxOrder?: boolean };
    const records = async () => {
      const entries: Imported[] = [];
      for (const view of ['all', 'review']) {
        const page = await http().get(imports).set(authHeader(manager)).query({ view, number: 'c368-' }).expect(200);
        entries.push(...page.body.items);
      }
      return entries;
    };
    const pending = (entries: Imported[]) => entries.filter(row => row.pendingMaxOrder).map(row => row.id).sort();
    const { invoiceId, requestIds } = target.receipt;
    const before = await records();
    expect(pending(before)).toEqual([invoiceId, archive.receipt.invoiceId].sort());
    const selected = before.find(row => row.id === invoiceId)!;
    expect(selected).toMatchObject({ invoiceId, version: expect.any(String) });
    const confirm = ({ id, version }: Imported, token = manager) =>
      http().post(imports + '/' + id + '/confirm-order').set(authHeader(token)).send({ version });
    await confirm(selected, reader).expect(403);
    await confirm({ ...selected, version: '0'.repeat(64) }).expect(409);
    await confirm(before.find(row => row.id === ordinary.receipt.invoiceId)!).expect(409);
    // Старая отметка работы не заменяет подтверждение импорта.
    const work = (id: string, orderInWork: boolean) => http().patch('/api/supply/requests/order-in-work')
      .set(authHeader(manager)).send({ invoiceId: id, orderInWork }).expect(200, { orderInWork });
    await work(archive.receipt.invoiceId, true);
    for (const page of [1, 2]) {
      expect(await board(manager, page)).toMatchObject({ total: 2, sum: 120, counts: { ordered: 2 },
        items: [{ invoiceId: ordinary.receipt.invoiceId }] });
    }
    await work(archive.receipt.invoiceId, false);
    await confirm(selected).expect(200, { invoiceId, confirmed: true });
    await confirm(selected).expect(409);
    expect(pending(await records())).toEqual([archive.receipt.invoiceId]);
    expect(await board(reader)).toMatchObject({ total: 4 });
    const visible = await Promise.all([1, 2, 3, 4].map(page => board(admin, page)));
    expect(visible[0]).toMatchObject({ total: 4, sum: 240, counts: { ordered: 4 } });
    const rows = visible.flatMap(page => page.items).filter(row => row.invoiceId === invoiceId);
    expect(rows.map(row => row.id).sort()).toEqual([...requestIds].sort());
    expect(rows.every(row => row.orderInWork === false && !row.paid)).toBe(true);
    await work(invoiceId, true);
    await work(invoiceId, false);
    expect(await board()).toMatchObject({ total: 4, sum: 240 });
    const pendingArchive = (await records()).find(row => row.id === archive.receipt.invoiceId)!;
    const conflict = maxInput(archive.data);
    conflict.group = 'Вторая группа';
    conflict.sourceId = createHash('sha256').update(JSON.stringify(['MAX_WEB', conflict.group, conflict.sha256])).digest('hex');
    conflict.lines[0].title = 'Другая позиция';
    await http().post(imports + '/register').set(authHeader(admin)).send(conflict).expect(200);
    expect(pending(await records())).toEqual([]);
    await confirm(pendingArchive).expect(409);
    expect(await board()).toMatchObject({ total: 4, sum: 240 });
    for (const doc of [ordinary, target, archive]) expect((await read(doc.data.uid).expect(200)).body).toEqual(doc.receipt);
    expect(await db().collection('stockmovements').countDocuments({})).toBe(0);
    expect(await db().collection('supplyinvoicepayments').countDocuments({})).toBe(0);
  });

  it('C369 — на сверке одна строка на счёт, все появления MAX и их версии остаются в журнале', async () => {
    const imports = '/api/supply/imports';
    const prefix = 'c369-';
    const list = async (view: 'review' | 'log', filters: Record<string, string | number> = {}) =>
      (await http().get(imports).set(authHeader(manager)).query({ view, number: prefix, ...filters }).expect(200)).body;
    const register = (data: SupplyInvoiceIntakeDto, group: string) => {
      const source = maxInput(data);
      source.group = group;
      source.sourceId = createHash('sha256').update(JSON.stringify([source.source, group, source.sha256])).digest('hex');
      Object.assign(source.lines[0], { article: 'QA-917' });
      return http().post(imports + '/register').set(authHeader(admin)).send(source).expect(200);
    };
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const { data } = await payloadOf(prefix + i);
      data.uid = 'c169-' + data.sourceSha256;
      ids.push((await post(data).expect(200)).body.invoiceId);
      await register(data, 'Основная группа');
      if (!i) await register(data, 'Повтор файла');
    }
    type Source = { id: string; version: string; group: string; existingInvoiceId: string; history: unknown[] };
    type Receipt = { id: string; version: string; reviewSources: Source[]; pendingMaxOrder?: boolean };
    const rows: Receipt[] = [];
    for (let page = 1; page <= 3; page++) {
      const result = await list('review', { limit: 3, page });
      expect(result).toMatchObject({ total: 8, counts: { review: 8, log: 17 } });
      expect(result.items).toHaveLength(page < 3 ? 3 : 2);
      rows.push(...result.items);
    }
    expect(rows.map(r => r.id).sort()).toEqual([...ids].sort());
    const log = await list('log');
    expect(log.items).toHaveLength(17);
    const appearances: Source[] = log.items.filter((r: Source) => r.group);
    expect(appearances).toHaveLength(9);
    for (const r of rows) {
      expect(r).toMatchObject({ invoiceId: r.id, pendingMaxOrder: true, version: expect.any(String) });
      expect(r.reviewSources).toHaveLength(r.id === ids[0] ? 2 : 1);
      for (const source of r.reviewSources) {
        expect(source.id).not.toBe(r.id);
        expect(source).toMatchObject({ existingInvoiceId: r.id, existing: { id: r.id }, version: expect.any(String),
          lines: [expect.objectContaining({ article: 'QA-917' }), expect.anything()] });
        expect(appearances).toContainEqual(expect.objectContaining({ id: source.id, version: source.version, history: source.history }));
      }
    }
    expect(rows.flatMap(r => r.reviewSources.map(s => s.id)).sort()).toEqual(appearances.map(s => s.id).sort());
    const filtered = await list('review', { group: 'Повтор файла' });
    expect(filtered).toMatchObject({ total: 1, items: [{ id: ids[0] }] });
    expect(filtered.items[0].group).toBe('Повтор файла');
    expect(filtered.items[0].reviewSources.map((s: Source) => s.group)).toEqual(['Повтор файла']);
    const chosen = rows.find(r => r.id === ids[0])!;
    const confirm = (row: Source | Receipt) => http().post(imports + '/' + row.id + '/confirm-order')
      .set(authHeader(manager)).send({ version: row.version });
    await confirm(chosen.reviewSources[0]).expect(409);
    await confirm(chosen).expect(200, { invoiceId: chosen.id, confirmed: true });
    const after: Receipt[] = (await list('review')).items;
    expect(after).toHaveLength(8);
    expect(after.filter(r => r.pendingMaxOrder).map(r => r.id).sort()).toEqual(ids.slice(1).sort());
    expect(after.find(r => r.id === chosen.id)!.reviewSources.map(s => s.id).sort())
      .toEqual(chosen.reviewSources.map(s => s.id).sort());
    expect((await list('log')).items.map((s: Source) => s.id).sort()).toEqual(log.items.map((s: Source) => s.id).sort());
  });

  it('параллельный POST и GET дают одну квитанцию, исходные цены и суммы видны в действующей карточке', async () => {
    const { data } = await payloadOf('qa-atomic');
    const { data: unrelated } = await payloadOf('qa-atomic-unrelated');
    const results = await Promise.all([post(data), post(data), post(unrelated)]);
    expect(results.map(result => [result.status, result.body.message])).toEqual([[200, undefined], [200, undefined], [200, undefined]]);
    const receipt = (await read(data.uid).expect(200)).body;
    expect(receipt).toEqual(results[0].body);
    expect(receipt).toEqual(results[1].body);
    expect(receipt).toEqual({ uid: data.uid, sourceSha256: data.sourceSha256, invoiceId: expect.any(String), payloadHash: expect.any(String), requestIds: [expect.any(String), expect.any(String)] });
    const view = (await http().get(invoicePath + receipt.invoiceId).set(authHeader(manager)).expect(200)).body;
    expect(view).toMatchObject({ no: data.no, date: date + 'T00:00:00.000Z', status: 'draft', amount: 120, sourceAmount: 120, calculatedVatAmount: 20, paymentState: 'unpaid' });
    expect(view.requests).toMatchObject([
      { id: receipt.requestIds[0], qty: 2, sourceUnitPrice: 40, sourceLineAmount: 80, accountingLineAmountRub: 96, status: 'ordered', paid: false },
      { id: receipt.requestIds[1], qty: 1, sourceUnitPrice: 20, sourceLineAmount: 20, accountingLineAmountRub: 24, status: 'ordered', paid: false },
    ]);
    expect(await db().collection('supplyinvoices').countDocuments({ intakeUid: data.uid })).toBe(1);
    expect(await db().collection('supplyrequests').countDocuments({ invoiceId: new Types.ObjectId(receipt.invoiceId) })).toBe(2);
    expect(await db().collection('photos').countDocuments({ sha256: data.sourceSha256 })).toBe(1);
    expect(await db().collection('stockmovements').countDocuments({})).toBe(0);
    expect(await db().collection('supplyinvoicepayments').countDocuments({})).toBe(0);
  });

  it('отклоняет изменённый payload, другой UID для оригинала и чужой аккаунт даже с тем же HTTP-ключом', async () => {
    const { data } = await payloadOf('qa-owned');
    const key = 'c169-supplier-cache-key';
    await post(data).set('Idempotency-Key', key).expect(200);
    await http().post(intake).set('Idempotency-Key', key).send(data).expect(401);
    await post(data, admin).set('Idempotency-Key', key).expect(409);
    await post({ ...data, no: data.no + '-edit' }).set('Idempotency-Key', key).expect(409);
    await post({ ...data, uid: data.uid + '-other', no: data.no + '-other' }).expect(409);
    await read(data.uid, admin).expect(409);
  });

  it('строгий контракт отклоняет пропуск строк, несогласованные итоги и дату, неподтверждённые стороны и поля оплаты', async () => {
    const { data } = await payloadOf('qa-invalid');
    for (const invalid of [
      { ...data, lines: [] }, { ...data, vatAmount: 4 }, { ...data, gross: 121 }, { ...data, date: '2026-02-30' },
      { ...data, supplierId: payerCompanyId }, { ...data, payerCompanyId: String(new Types.ObjectId()) },
      { ...data, currency: 'USD' }, { ...data, vatMode: 'mixed' }, { ...data, issue: true },
      { ...data, lines: [{ ...data.lines[0], materialId: String(new Types.ObjectId()) }] },
    ]) await post(invalid).expect(400);
    const wrongParty = await db().collection('organizations').insertOne({ name: 'Нет роли', inn: '7707083893', deletedAt: null });
    await post({ ...data, supplierId: String(wrongParty.insertedId) }).expect(400);
    expect(await db().collection('supplyinvoices').countDocuments({ intakeUid: data.uid })).toBe(0);
  });

  it('видит мягко удалённый старый счёт, счёт в отдельных заявках и настоящий SHA старого файла без хеша в Mongo', async () => {
    const { data, pdf } = await payloadOf('qa-legacy');
    const supplier = new Types.ObjectId(supplierId);
    const payer = new Types.ObjectId(payerCompanyId);
    const sample = { supplierId: supplier, payerCompanyId: payer, date: new Date(date), status: 'draft', deletedAt: new Date() };
    const old = await db().collection('supplyinvoices').insertOne({ ...sample, no: '№ ' + data.no.toUpperCase() });
    await post(data).expect(409);
    await db().collection('supplyinvoices').deleteOne({ _id: old.insertedId });
    const oldLine = await db().collection('supplyrequests').insertOne({ supplierId: supplier, companyId: payer, invoiceDate: new Date(date), invoiceNo: data.no, deletedAt: new Date() });
    await post(data).expect(409);
    await db().collection('supplyrequests').deleteOne({ _id: oldLine.insertedId });

    await writeFile(join(folder, 'legacy-same.pdf'), pdf);
    const photo = await db().collection('photos').insertOne({ storageUrl: '/uploads/legacy-same.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length });
    await db().collection('supplyinvoices').insertOne({ ...sample, no: 'Другой старый номер', fileIds: [photo.insertedId] });
    await post(data).expect(409);
  });

  it('обычная правка номера и импорт не создают два счёта; ручной дубль требует явной причины', async () => {
    const { data } = await payloadOf('qa-race-key');
    const old = await db().collection('supplyinvoices').insertOne({
      no: 'Прежний номер', supplierId: new Types.ObjectId(supplierId), payerCompanyId: new Types.ObjectId(payerCompanyId),
      date: new Date(date), status: 'draft', version: 0, deletedAt: null, fileIds: [],
    });
    const patch = (body: object) => http().patch(invoicePath + old.insertedId).set(authHeader(manager)).send(body);
    const responses = await Promise.all([post(data), patch({ no: data.no })]);
    expect(responses.map(res => res.status).sort()).toEqual([200, 409]);
    expect(await db().collection('supplyinvoices').countDocuments({ no: data.no })).toBe(1);

    const { data: alreadyImported } = await payloadOf('qa-reason-key');
    const receipt = (await post(alreadyImported).expect(200)).body;
    await patch({ no: alreadyImported.no }).expect(409);
    const changed = await patch({ no: alreadyImported.no, duplicateReason: 'Отдельная поставка' }).expect(200);
    expect(changed.body.duplicateOf).toBe(receipt.invoiceId);
  });

  it('правка файла в счёте после приёмки и импорт сверяются по физическому SHA', async () => {
    const { data, pdf } = await payloadOf('qa-race-file');
    await writeFile(join(folder, 'legacy-race.pdf'), pdf);
    const legacyFile = await db().collection('photos').insertOne({
      mimeType: 'application/pdf', sizeBytes: pdf.length, storageUrl: '/uploads/legacy-race.pdf',
    });
    const old = await db().collection('supplyinvoices').insertOne({
      no: 'Отдельный старый номер', supplierId: new Types.ObjectId(supplierId),
      payerCompanyId: new Types.ObjectId(payerCompanyId), date: new Date(date),
      status: 'issued', version: 0, deletedAt: null, fileIds: [], receiptBoundaryAt: new Date(),
    });
    const patch = http().patch(invoicePath + old.insertedId).set(authHeader(manager)).send({ fileIds: [String(legacyFile.insertedId)] });
    const responses = await Promise.all([post(data), patch]);
    expect(responses.map(res => [res.status, res.body.message]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [200, undefined], [409, expect.anything()],
    ]);
    const oldNow = await db().collection('supplyinvoices').findOne({ _id: old.insertedId });
    const newNow = await db().collection('supplyinvoices').findOne({ intakeUid: data.uid });
    expect(Number(Boolean(oldNow?.fileIds.length)) + Number(Boolean(newNow))).toBe(1);
  });

  it('повтор проверяет живой состав и фактический PDF, удалённая карточка оставляет ключ занятым', async () => {
    const { data, source, pdf } = await payloadOf('qa-tamper');
    const receipt = (await post(data).expect(200)).body;
    const id = new Types.ObjectId(receipt.invoiceId);
    const rowId = new Types.ObjectId(receipt.requestIds[0]);
    const file = join(folder, 'document-intake', basename(source.storageUrl));
    const different = Buffer.from(pdf);
    different[different.length - 3] = 0;
    await writeFile(file, different);
    await read(data.uid).expect(409);
    await writeFile(file, pdf);
    await db().collection('supplyrequests').updateOne({ _id: rowId }, { $set: { qty: 99 } });
    await read(data.uid).expect(409);
    await db().collection('supplyrequests').updateOne({ _id: rowId }, { $set: { qty: data.lines[0].qty } });
    await read(data.uid).expect(200);
    await db().collection('supplyinvoices').updateOne({ _id: id }, { $set: { deletedAt: new Date() } });
    await read(data.uid).expect(409);
    await post(data).expect(409);
  });

  it('закрытый раздел, денежная маска и ограниченный склад блокируют импорт и квитанцию', async () => {
    const { data } = await payloadOf('qa-scope');
    const { data: existing } = await payloadOf('qa-scope-existing');
    await post(existing).expect(200);
    const roles = db().collection('roles');
    const filter = { name: 'manager' };
    const before = await roles.findOne(filter);
    try {
      await roles.updateOne(filter, { $set: { appSections: ['home'] } });
      await post(data).expect(403);
      await read(existing.uid).expect(403);
      await roles.updateOne(filter, { $set: { appSections: before?.appSections ?? [], money: false } });
      await post(data).expect(403);
      await read(existing.uid).expect(403);
      await roles.updateOne(filter, { $set: { money: true, warehouseIds: [], stockCategoryIds: [String(new Types.ObjectId())] } });
      await post(data).expect(403);
      await read(existing.uid).expect(403);
    } finally {
      await roles.replaceOne(filter, before!);
    }
  });

  it('сбой записи строки откатывает шапку, номера и заявки; повтор завершает этот импорт', async () => {
    const { data } = await payloadOf('qa-rollback');
    const count = await db().collection('supplyrequests').countDocuments({});
    const counter = () => db().collection('counters').findOne({ entity: 'SupplyRequest', prefix: 'N', year: 0 });
    const originalCounter = await counter();
    const stub = jest.spyOn(ctx!.connection.models.SupplyRequest, 'insertMany').mockRejectedValueOnce(new Error('Тестовый сбой вставки строк'));
    try {
      await post(data).expect(500);
      await read(data.uid).expect(404);
      expect(await db().collection('supplyrequests').countDocuments({})).toBe(count);
      expect((await counter())?.seq).toBe(originalCounter?.seq);
    } finally {
      stub.mockRestore();
    }
    await post(data).expect(200);
  });

  it('C284 — два счёта и повтор. Одна новая карточка, точный вариант существующей и нет прихода', async () => {
    const { data } = await payloadOf('qa-goods-a');
    const { data: other } = await payloadOf('qa-goods-b');
    const { insertedId: category } = await db().collection('categories').insertOne({
      name: 'Товарная категория QA', slug: 'qa-goods-a', type: 'material', isActive: true, skuPrefix: 'QAG', deletedAt: null,
    });
    const categoryId = String(category);
    const { insertedId: material } = await db().collection('materials').insertOne({
      article: 'QA-B', sku: 'QAG-B', name: 'Тара QA', invoiceName: data.lines[1].title,
      categoryId: category, unit: 'шт.', colors: ['Белый', 'Синий'], materialKind: 'purchased',
    });
    const beforeCard = await db().collection('materials').findOne({ _id: material });
    const plan = [
      { rowKey: 'b', article: 'QA-B', internalArticle: 'QAG-B', materialId: String(material), color: 'Синий', verified: true },
      { rowKey: 'a', article: 'QA-A', createIfMissing: true, categoryId, materialKind: 'raw', materialGrade: 'АД31',
        dimensions: [{ type: 'thickness', value: 2 }], verified: true },
    ];
    const first = { ...data, materialPlan: plan };
    const results = await Promise.all([post(first), post(first), post({ ...other, materialPlan: plan })]);
    expect(results.map(r => [r.status, r.body.message])).toEqual([[200, undefined], [200, undefined], [200, undefined]]);
    expect(results[0].body).toEqual(results[1].body);
    expect((await read(data.uid).expect(200)).body).toEqual(results[0].body);
    expect(await db().collection('materials').findOne({ _id: material })).toEqual(beforeCard);
    const cards = await db().collection('materials').find({ article: 'QA-A' }).toArray();
    expect(cards).toHaveLength(1);
    expect(await db().collection('materials').countDocuments({ _id: cards[0]._id, categoryId: category })).toBe(1);
    expect(cards[0]).toMatchObject({ name: data.lines[0].title, materialGrade: 'АД31',
      dimensions: [expect.objectContaining({ type: 'thickness', value: 2 })], stockQty: 0 });
    for (const result of [results[0], results[2]]) {
      const [a, b] = result.body.requestIds.map((id: string) => new Types.ObjectId(id));
      expect(await db().collection('supplyrequests').countDocuments({ _id: a, materialId: cards[0]._id, categoryId: category, article: 'QA-A' })).toBe(1);
      expect(await db().collection('supplyrequests').countDocuments({ _id: b, materialId: material, article: 'QA-B', color: 'Синий' })).toBe(1);
    }
    const list = (view: string) => http().get('/api/supply/imports').set(authHeader(manager)).query({ view, number: data.no });
    const display = (await list('all').expect(200)).body;
    expect(display.items).toMatchObject([{ invoiceId: results[0].body.invoiceId, lines: [
      { article: 'QA-A', title: data.lines[0].title }, { article: 'QA-B', materialName: 'Тара QA' },
    ] }]);
    const roles = db().collection('roles');
    const before = await roles.findOne({ name: 'manager' });
    try {
      await roles.updateOne({ name: 'manager' }, { $set: { appSections: ['requests'] } });
      await post(first).expect(403);
      await read(data.uid).expect(403);
    } finally { await roles.replaceOne({ name: 'manager' }, before!); }
    await post({ ...first, materialPlan: [{ ...plan[0], color: 'Белый' }, plan[1]] }).expect(409);
    await db().collection('supplyrequests').updateOne({ _id: new Types.ObjectId(results[0].body.requestIds[1]) }, { $set: { color: 'Белый' } });
    await read(data.uid).expect(409);
    await read(other.uid).expect(200);
    expect((await list('all').expect(200)).body.items).toEqual([]);
    expect((await list('review').expect(200)).body.items).toMatchObject([{ existingInvoiceId: results[0].body.invoiceId }]);
    expect(await db().collection('stockmovements').countDocuments({})).toBe(0);
    expect(await db().collection('supplyinvoicepayments').countDocuments({})).toBe(0);
  });

  it('C284 — отказ после создания карточек откатывает обе, нумерацию и счёт. Повтор безопасен', async () => {
    const { data } = await payloadOf('qa-goods-retry');
    const { insertedId } = await db().collection('categories').insertOne({
      name: 'Пробный материал QA', slug: 'qa-goods-r', type: 'material', isActive: true, skuPrefix: 'QAR', deletedAt: null,
    });
    const lines = data.lines.map(line => ({ ...line, title: 'Пробный товар QA ' + line.rowKey }));
    const plan = lines.map(line => ({ rowKey: line.rowKey, verified: true, categoryId: String(insertedId),
      materialKind: 'purchased', createIfMissing: true, article: 'QAR-' + line.rowKey }));
    const payload = { ...data, lines, materialPlan: plan };
    for (const invalid of [[plan[0]], [plan[1], plan[1]], [{ ...plan[0], verified: false }, plan[1]],
      [{ ...plan[0], categoryId: undefined }, plan[1]], [{ ...plan[0], stockQty: 42 }, plan[1]]]) {
      await post({ ...payload, materialPlan: invalid }).expect(400);
    }
    await post({ ...payload, lines: [lines[0], { ...lines[1], title: 'Услуга доставки' }] }).expect(409);
    const stub = jest.spyOn(ctx!.connection.models.SupplyRequest, 'insertMany').mockRejectedValueOnce(new Error('Проверка отката карточек'));
    try { await post(payload).expect(500); } finally { stub.mockRestore(); }
    const cards = () => db().collection('materials').countDocuments({ article: { $in: ['QAR-a', 'QAR-b'] } });
    expect(await cards()).toBe(0);
    expect(await db().collection('counters').countDocuments({ entity: 'Material', prefix: 'QAR' })).toBe(0);
    await read(data.uid).expect(404);
    await post(payload).expect(200);
    await post(payload).expect(200);
    expect(await cards()).toBe(2);
  });

  it.each(['patch', 'archive'])('C284 — %s после проверки карточки прерывает привязку и откатывает импорт', async action => {
    const { data } = await payloadOf('qa-goods-lock-' + action);
    const article = 'QA-LOCK-' + action;
    const title = 'Материал для проверки ' + action;
    const { insertedId } = await db().collection('materials').insertOne({
      article, name: title, unit: 'шт', materialKind: 'purchased', deletedAt: null, __v: 0,
    });
    const target = '/api/materials/' + insertedId;
    const catalog = ctx!.module.get(MaterialService);
    const lock = catalog.lockForIntake.bind(catalog);
    // После чтения снимка, до блокировки. Встречная запись проходит через реальный HTTP.
    const race = jest.spyOn(catalog, 'lockForIntake').mockImplementationOnce(async (ids, session) => {
      if (action === 'patch') await http().patch(target).set(authHeader(admin)).send({ name: title + ' новый', article: article + 'N' }).expect(200);
      else await http().delete(target).set(authHeader(admin)).expect(204);
      await lock(ids, session);
    });
    const payload = { ...data, lines: [{ ...data.lines[0], title, unit: 'шт', qty: 1, unitPrice: 100, amount: 100 }],
      materialPlan: [{ rowKey: 'a', article, verified: true, materialId: String(insertedId) }] };
    try {
      const result = await post(payload);
      expect([result.status, result.body.message]).toEqual([409, expect.stringContaining('изменилась во время привязки')]);
      expect(race).toHaveBeenCalledTimes(1);
    } finally { race.mockRestore(); }
    const card = await db().collection('materials').findOne({ _id: insertedId });
    if (action === 'patch') expect(card?.article).toBe(article + 'N');
    else expect(card?.deletedAt).toBeInstanceOf(Date);
    expect(card).not.toHaveProperty('_intakeBindingLock');
    expect(await db().collection('supplyinvoices').countDocuments({ intakeUid: data.uid })).toBe(0);
    expect(await db().collection('supplyrequests').countDocuments({ materialId: insertedId })).toBe(0);
  });

  it('без уникального индекса ответ 503 приходит до записи счёта или строк', async () => {
    const { data } = await payloadOf('qa-no-index');
    const count = await db().collection('supplyrequests').countDocuments();
    await db().collection('supplyinvoices').dropIndex(SUPPLY_INTAKE_INDEXES.intakeBusinessKey);
    try {
      await post(data).expect(503);
      await read(data.uid).expect(503);
      expect(await db().collection('supplyinvoices').countDocuments({ intakeUid: data.uid })).toBe(0);
      expect(await db().collection('supplyrequests').countDocuments()).toBe(count);
    } finally {
      await ctx!.connection.models.SupplyInvoice.createIndexes();
    }
  });
});
