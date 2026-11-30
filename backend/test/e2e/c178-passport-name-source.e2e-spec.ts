import request from 'supertest';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { join } from 'path';
import sharp from 'sharp';
import PDFDocument from 'pdfkit';
import { Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { createTestApp, type TestContext } from '../setup/test-db';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { uploadsRoot } from '../../src/common/uploads/safe-path';
import { PassportPdfService } from '../../src/modules/product-passport/passport-pdf.service';
import { ProductPassportService } from '../../src/modules/product-passport/product-passport.service';

describe('C178: название паспорта из изделия, ручное имя и история', () => {
  let ctx: TestContext, access: string, actorId: string;
  const firm = new Types.ObjectId(), install = new Types.ObjectId(), photo = new Types.ObjectId(), material = new Types.ObjectId();
  const file = `c178-name-${randomUUID()}.png`;
  const db = () => ctx.connection.db!;
  const http = () => request(ctx.app.getHttpServer());
  const auth = () => authHeader(access);
  const read = async (id: string) => db().collection('productpassports').findOne({ _id: new Types.ObjectId(id) });
  beforeAll(async () => {
    const name = process.env.MONGO_DB_TEST ?? 'datacore-test';
    const host = new URL(process.env.MONGO_URI ?? 'mongodb://localhost:27017/datacore-test').hostname;
    if (!/^datacore-test(?:-[a-z0-9-]+)?$/.test(name) || !['127.0.0.1', 'localhost'].includes(host)) throw Error('C178: только локальная test-БД');
    ctx = await createTestApp({ strictValidation: true });
    await ctx.connection.model('ProductPassport').init();
    const login = await loginAsAdmin(ctx.app); access = login.access; actorId = login.user.id;
    await db().collection('organizations').insertOne({ _id: firm, name: 'C178 Тестовая фирма', inn: '2310000178', isOurCompany: true, deletedAt: null });
    await db().collection('dict_values').insertMany([
      { dict: 'passportMaterials', _id: material, code: 'NAME_STEEL', name: 'Сталь', madeOf: 'стали', deletedAt: null },
      { dict: 'passportCategories', code: 'BLG', name: 'Благоустройство', serviceLifeYears: 5, warrantyMonths: 12, requiredImages: 'mounting', deletedAt: null },
      { dict: 'passportInstall', _id: install, code: 'anchor', name: 'Анкерное крепление', schemesMounting: [photo], deletedAt: null },
    ]);
    await db().collection('passporttemplates').insertMany(['ALL_V2', 'BLG'].map(category => ({ category, version: 1, isActive: true, deletedAt: null,
      sections: [{ key: 'general', title: 'Безопасность', paragraphs: ['Исходное правило безопасности.'] }], tables: [],
    })));
    await fs.mkdir(uploadsRoot(), { recursive: true });
    await sharp({ create: { width: 30, height: 24, channels: 3, background: '#aabbcc' } }).png().toFile(join(uploadsRoot(), file));
    await db().collection('photos').insertOne({ _id: photo, storageUrl: '/uploads/' + file, mimeType: 'image/png', deletedAt: null });
  });
  afterAll(async () => { await ctx?.cleanup(); await fs.unlink(join(uploadsRoot(), file)).catch(() => undefined); });

  async function line() {
    const productId = (await db().collection('products').insertOne({ sku: 'NAME-' + randomUUID(), name: 'Имя карточки изделия', deletedAt: null,
      dimensions: { length: 500, width: 400, height: 450, unit: 'мм' }, weightKg: 25, purpose: 'Для отдыха.', materialsText: 'Материалы: сталь.',
      passportDefaults: { passportCategory: 'BLG', materialIds: [material], installationTypeId: install, serviceLifeYears: 5, joints: ['solid'], simpleDescription: { text: 'Описание изделия.', partIds: [] } },
    })).insertedId;
    await db().collection('productphotos').insertMany(['overview','dimensions'].map(kind => ({ productId, photoId: photo, kind, purpose: 'passport', sortOrder: 0, deletedAt: null })));
    const salesOrderId = (await db().collection('salesorders').insertOne({ orderNo: 'NAME-' + randomUUID(), companyId: firm, customer: 'Заказчик', stage: 'new', deletedAt: null })).insertedId;
    const incomeId = (await db().collection('incomes').insertOne({ orderId: salesOrderId, productId, title: 'Иное название строки договора', qty: 1, lineNo: 1, deletedAt: null })).insertedId;
    return { productId, salesOrderId, incomeId };
  }
  const body = (r: Awaited<ReturnType<typeof line>>, variant = 'short') => ({ productId: String(r.productId), salesOrderId: String(r.salesOrderId), incomeId: String(r.incomeId), supplierOrgId: String(firm), presentationVersion: 1, variant });
  it('название при создании принадлежит одной позиции, совпадает с обложкой, планом и поиском очереди', async () => {
    const r = await line();
    const second = (await db().collection('incomes').insertOne({ orderId: r.salesOrderId, productId: r.productId, title: 'Другая позиция договора', lineNo: 2, qty: 1, deletedAt: null })).insertedId;
    await db().collection('designtasks').insertOne({ incomeId: r.incomeId, status: 'done', deletedAt: null });
    const own = 'Индивидуальная обложка', modelName = 'Имя карточки изделия';
    const draftBody = { ...body(r), name: own, manualText: ['name'] };
    const plan = async () => (await http().get('/api/passports/order/' + r.salesOrderId + '/plan').query({ presentationVersion: 1, variant: 'short' }).set(auth()).expect(200)).body.lines;
    const pdfs = ctx.app.get(PassportPdfService);
    const coverName = async (render: () => Promise<{ buf: Buffer }>) => {
      const texts = jest.spyOn(PDFDocument.prototype, 'text');
      try {
        expect((await render()).buf.subarray(0, 5).toString()).toBe('%PDF-');
        const calls = texts.mock.calls.map(([value]) => value);
        const titleAt = calls.findIndex(value => String(value).startsWith('ПАСПОРТ №'));
        expect(titleAt).toBeGreaterThanOrEqual(0);
        return calls[titleAt + 1];
      } finally { texts.mockRestore(); }
    };
    expect((await plan()).map((p: { printName: string }) => p.printName)).toEqual([modelName, modelName]);
    expect(await coverName(() => pdfs.preview(String(r.productId), { presentationVersion: 1, variant: 'short' }))).toBe(modelName);
    const created = (await http().post('/api/passports').set(auth()).send(draftBody).expect(201)).body;
    const repeat = (await http().post('/api/passports').set(auth()).send({ ...draftBody, name: 'Название из другой вкладки' }).expect(201)).body;
    expect(repeat).toMatchObject({ id: created.id, name: own, status: 'draft', instanceManualText: ['name'] });
    expect(created.passportNo).toBeUndefined();
    expect(await db().collection('productpassports').countDocuments({ incomeId: { $in: [r.incomeId, second] } })).toBe(1);
    expect((await plan()).map((p: { printName: string }) => p.printName)).toEqual([own, modelName]);
    const queue = (await http().get('/api/passports/queue').set(auth()).query({ search: own }).expect(200)).body;
    expect(queue.items).toEqual([expect.objectContaining({ incomeId: String(r.incomeId), printName: own })]);
    expect(await coverName(() => pdfs.pdf(created.id, { readOnly: true }))).toBe(own);
    await http().post('/api/passports/' + created.id + '/issue').set(auth()).send({ presentationVersion: 1, variant: 'short' }).expect(200);
    const number = (await read(created.id))!.passportNumber;
    const renamed = 'Название после выпуска';
    await http().patch('/api/passports/' + created.id).set(auth()).send({ name: renamed }).expect(200);
    expect((await http().get('/api/passports/' + created.id).set(auth()).expect(200)).body).toMatchObject({ name: renamed, passportNumber: number, revision: 2 });
    expect(await coverName(() => pdfs.pdf(created.id, { readOnly: true }))).toBe(renamed);
    expect((await plan()).map((p: { printName: string }) => p.printName)).toEqual([renamed, modelName]);
  });
  it('два одновременных сохранения разных названий возвращают один черновик без подмены победителя', async () => {
    const r = await line();
    const names = ['Анкерная стойка', 'Стойка секции'];
    const saved = await Promise.all(names.map(name => http().post('/api/passports').set(auth()).send({ ...body(r), name, manualText: ['name'] }).expect(201)));
    expect(names).toContain(saved[0].body.name);
    expect(saved[1].body).toMatchObject({ id: saved[0].body.id, status: 'draft', name: saved[0].body.name });
    expect((await read(saved[0].body.id))!.name).toBe(saved[0].body.name);
    expect(await db().collection('productpassports').countDocuments({ incomeId: r.incomeId })).toBe(1);
  });
  it.each(['draft', 'issued'])('%s: устаревшее окно получает 409 и сохраняет ручные поля другой вкладки', async status => {
    const r = await line(), created = (await http().post('/api/passports').set(auth()).send(body(r)).expect(201)).body;
    const url = '/api/passports/' + created.id;
    if (status === 'issued') await http().post(url + '/issue').set(auth()).send({ presentationVersion: 1, variant: 'short' }).expect(200);
    const initial = (await http().get(url).set(auth()).expect(200)).body;
    expect(initial.updatedAt).toEqual(expect.any(String));
    await http().patch(url).set(auth()).send({ name: 'Из первой вкладки', purpose: 'Назначение введено вручную', manualText: ['purpose', 'name'], expectedUpdatedAt: initial.updatedAt }).expect(200);
    const first = (await read(created.id))!;
    await http().patch(url).set(auth()).send({ name: 'Из устаревшей второй вкладки', manualText: ['name'], expectedUpdatedAt: initial.updatedAt }).expect(409);
    expect(await read(created.id)).toEqual(first);
    expect(first.manualText).toContain('purpose');
    expect(first.name).toBe('Из первой вкладки');
    expect(first).not.toHaveProperty('expectedUpdatedAt');
    await http().patch(url).set(auth()).send({ name: 'Неверная дата', expectedUpdatedAt: 'ошибка' }).expect(400);
  });
  it('смена названия позиции во время подготовки черновика откатывает создание вместе с захватом позиции', async () => {
    const r = await line();
    const service = ctx.app.get(ProductPassportService) as unknown as { applySnapshot(...args: unknown[]): Promise<unknown> };
    const original = service.applySnapshot.bind(service);
    const prepare = jest.spyOn(service, 'applySnapshot').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      await db().collection('incomes').updateOne({ _id: r.incomeId }, { $set: { title: 'Изменено, пока сервер готовил паспорт' } });
      return result;
    });
    try {
      await http().post('/api/passports').set(auth()).send({ ...body(r), name: 'Иное название строки договора', nameSource: 'orderLine' }).expect(409);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(await db().collection('productpassports').countDocuments({ incomeId: r.incomeId })).toBe(0);
      expect((await db().collection('incomes').findOne({ _id: r.incomeId }))!.passportEpoch ?? 0).toBe(0);
    } finally { prepare.mockRestore(); }
  });
  it('имя из позиции сверяется при создании и правке, ручной ввод независим, готовый PDF допускает правку примечания', async () => {
    const r = await line(), selected = 'Иное название строки договора';
    await db().collection('incomes').updateOne({ _id: r.incomeId }, { $set: { title: 'Новая формулировка договора' } });
    const create = { ...body(r), name: selected, manualText: ['name'] };
    await http().post('/api/passports').set(auth()).send({ ...create, nameSource: 'orderLine' }).expect(409);
    expect(await db().collection('productpassports').countDocuments({ incomeId: r.incomeId })).toBe(0);
    const created = (await http().post('/api/passports').set(auth()).send(create).expect(201)).body;
    const url = '/api/passports/' + created.id;
    const stale = await read(created.id);
    await http().patch(url).set(auth()).send({ name: selected, manualText: ['name'], nameSource: 'orderLine', expectedUpdatedAt: created.updatedAt }).expect(409);
    expect(await read(created.id)).toEqual(stale);
    await http().patch(url).set(auth()).send({ name: 'Новая формулировка договора', nameSource: 'orderLine', expectedUpdatedAt: created.updatedAt }).expect(200);
    const saved = (await read(created.id))!;
    expect(saved.name).toBe('Новая формулировка договора');
    expect(saved).not.toHaveProperty('nameSource');
    await http().post(url + '/issue').set(auth()).send({ presentationVersion: 1, variant: 'short' }).expect(200);
    const pdf = await ctx.app.get(PassportPdfService).pdf(created.id, { readOnly: true });
    await http().post(url + '/print-file').set(auth()).attach('file', pdf.buf, { filename: 'external.pdf', contentType: 'application/pdf' }).expect(201);
    try {
      const fileRow = (await read(created.id))!;
      await http().patch(url).set(auth()).send({ name: 'Подменённое название' }).expect(409);
      expect(await read(created.id)).toEqual(fileRow);
      await http().patch(url).set(auth()).send({ note: 'Замечание к файлу' }).expect(200);
      expect((await read(created.id))!.note).toBe('Замечание к файлу');
    } finally { await http().delete(url + '/print-file').set(auth()).expect(200); }
  });
  it.each(['short','full'])('%s: create/GET/issue/PDF используют имя продукта, line title не становится own', async variant => {
    const r = await line();
    const created = (await http().post('/api/passports').set(auth()).send(body(r, variant)).expect(201)).body;
    expect(created.name).toBe('Имя карточки изделия');
    const stored = (await read(created.id))!;
    expect(stored.instanceManualText ?? []).not.toContain('name'); expect(stored.manualText ?? []).not.toContain('name');
    await db().collection('products').updateOne({ _id: r.productId }, { $set: { name: 'Обновлённое имя изделия' } });
    expect((await http().get('/api/passports/' + created.id).set(auth()).expect(200)).body.name).toBe('Обновлённое имя изделия');
    const plan = await http().get('/api/passports/order/' + r.salesOrderId + '/plan').query({ presentationVersion: 1, variant }).set(auth()).expect(200);
    expect(plan.body.lines[0]).toMatchObject({ printName: 'Обновлённое имя изделия', title: 'Иное название строки договора' });
    await http().post('/api/passports/' + created.id + '/issue').set(auth()).send({ presentationVersion: 1, variant }).expect(200);
    const issued = (await read(created.id))!; expect(issued.name).toBe('Обновлённое имя изделия');
    expect(String(issued.productId)).toBe(String(r.productId)); expect(String(issued.incomeId)).toBe(String(r.incomeId));
    const pdfs = ctx.app.get(PassportPdfService), render = jest.spyOn(pdfs as unknown as { render(row: Record<string, unknown>, opts: Record<string, unknown>): Promise<Buffer> }, 'render');
    try { expect((await pdfs.pdf(created.id, { readOnly: true })).buf.subarray(0,5).toString()).toBe('%PDF-'); expect(render.mock.calls.at(-1)![0].name).toBe(issued.name); } finally { render.mockRestore(); }
    await db().collection('products').updateOne({ _id: r.productId }, { $set: { name: 'Позднее изменение карточки' } });
    expect((await http().get('/api/passports/' + created.id).set(auth()).expect(200)).body.name).toBe(issued.name);
    expect((await db().collection('incomes').findOne({ _id: r.incomeId }))!.title).toBe('Иное название строки договора');
  });
  it('настоящее ручное имя bound draft сохраняется при GET/issue; issued PATCH даёт историю и старый PDF', async () => {
    const r = await line(), created = (await http().post('/api/passports').set(auth()).send(body(r)).expect(201)).body;
    await http().patch('/api/passports/' + created.id).set(auth()).send({ name: 'Ручное имя экземпляра', manualText: ['name'] }).expect(200);
    await db().collection('incomes').updateOne({ _id: r.incomeId }, { $set: { title: 'Новая строка договора' } });
    await db().collection('products').updateOne({ _id: r.productId }, { $set: { name: 'Новое имя карточки' } });
    expect((await http().get('/api/passports/' + created.id).set(auth()).expect(200)).body.name).toBe('Ручное имя экземпляра');
    await http().post('/api/passports/' + created.id + '/issue').set(auth()).send({ presentationVersion: 1, variant: 'short' }).expect(200);
    const before = (await read(created.id))!; expect(before.name).toBe('Ручное имя экземпляра');
    const user = new Types.ObjectId(); await db().collection('users').insertOne({ _id: user, username: 'name-reader', role: 'user', isActive: true, isOwner: false, passwordHash: 'unused' });
    const token = await ctx.app.get(JwtService).signAsync({ sub: String(user), username: 'name-reader', role: 'user' });
    await http().patch('/api/passports/' + created.id).set(authHeader(token)).send({ name: 'Запрещено' }).expect(403);
    await http().patch('/api/passports/' + created.id).set(auth()).send({ name: 'Осознанная новая редакция' }).expect(200);
    const after = (await read(created.id))!;
    expect(after).toMatchObject({ name: 'Осознанная новая редакция', passportNumber: before.passportNumber, revision: 2 });
    expect(after.revisions[0]).toMatchObject({ by: actorId, data: { name: before.name, printSnapshot: before.printSnapshot } });
    const pdfs = ctx.app.get(PassportPdfService), render = jest.spyOn(pdfs as unknown as { render(row: Record<string, unknown>, opts: Record<string, unknown>): Promise<Buffer> }, 'render');
    try {
      await pdfs.pdf(created.id, { readOnly: true }); expect(render.mock.calls.at(-1)![0].name).toBe(after.name);
      const previous = { ...after, ...after.revisions[0].data };
      expect((await (pdfs as unknown as { render(row: Record<string, unknown>, opts: Record<string, unknown>): Promise<Buffer> }).render(previous, {})).subarray(0,5).toString()).toBe('%PDF-');
      expect(render.mock.calls.at(-1)![0].name).toBe(before.name);
    } finally { render.mockRestore(); }
  });
  it.each([undefined, 1])('order batch version %s не передаёт line title как manualname', async presentationVersion => {
    const r = await line();
    const result = (await http().post('/api/passports/order/' + r.salesOrderId + '/issue').set(auth()).send({ ...(presentationVersion ? { presentationVersion, variant: 'short' } : {}) }).expect(200)).body;
    expect(result.counts).toEqual({ issued: 1, skipped: 0 });
    const passport = await db().collection('productpassports').findOne({ incomeId: r.incomeId });
    expect(passport!.name).toBe('Имя карточки изделия'); expect(passport!.manualText ?? []).not.toContain('name');
  });
  it('standalone без productId сохраняет штатное ручное название', async () => {
    const created = (await http().post('/api/passports').set(auth()).send({ name: 'Самостоятельный паспорт', supplierOrgId: String(firm) }).expect(201)).body;
    expect((await http().get('/api/passports/' + created.id).set(auth()).expect(200)).body.name).toBe('Самостоятельный паспорт');
  });
});
