/**
 * C173 — независимые сценарии выпуска паспортов (только QA-копия, только datacore-test-c173).
 * Тест фиксирует фактическое поведение в EVIDENCE (results.json + PDF), не исправляет код.
 * Жёсткие expect — только на изоляцию среды; остальное записывается как факт для CASES.md.
 */
import type { INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import { promises as fs } from 'fs';
import { join } from 'path';
import { randomUUID, createHash } from 'crypto';
import sharp from 'sharp';
import request from 'supertest';
import { PassportPdfService } from '../../src/modules/product-passport/passport-pdf.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

type Rec = Record<string, unknown>;

describe('C173: независимые сценарии паспортов', () => {
  let ctx: TestContext | undefined, app: INestApplication, token: string;
  const OUT = process.env.C173_OUT ?? '';
  const results: Rec[] = [];
  const db = () => ctx!.connection.db!;
  const http = () => request(app.getHttpServer());
  const auth = (t = token) => authHeader(t);
  const oid = (v: unknown) => new Types.ObjectId(String(v));
  const rec = (id: string, data: Rec) => { results.push({ id, ...data }); };
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex').slice(0, 16);

  async function savePdf(name: string, buf: Buffer) {
    await fs.mkdir(join(OUT, 'pdf'), { recursive: true });
    await fs.writeFile(join(OUT, 'pdf', name), buf);
    return { file: `pdf/${name}`, bytes: buf.length, sha: sha(buf), isPdf: buf.subarray(0, 5).toString() === '%PDF-' };
  }
  async function getPdf(name: string, url: string, t = token) {
    const r = await http().get(url).set(auth(t)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    if (r.status !== 200) return { status: r.status, error: String((r.body as Buffer)?.toString?.('utf8') ?? '').slice(0, 300) };
    return { status: 200, ...(await savePdf(name, r.body as Buffer)) };
  }
  async function marker(label: string, color: string, w = 1200, h = 800) {
    const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${color}"/>` +
      `<rect x="20" y="20" width="${w - 40}" height="${h - 40}" fill="none" stroke="#000" stroke-width="10"/>` +
      `<text x="50%" y="52%" font-size="100" font-family="Arial" font-weight="bold" text-anchor="middle" fill="#000">${label}</text></svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }
  async function upload(buf: Buffer, name: string, t = token) {
    const r = await http().post('/api/photos/upload?purpose=passport').set(auth(t)).attach('file', buf, { filename: name, contentType: 'image/png' });
    if (r.status !== 201 && r.status !== 200) throw new Error(`upload ${r.status} ${JSON.stringify(r.body)}`);
    return String(r.body.id ?? r.body._id);
  }
  async function cadSet(tag: string, colors: [string, string, string]) {
    const [o, d, f] = await Promise.all([marker(`OVERVIEW ${tag}`, colors[0]), marker(`DIMENSIONS ${tag}`, colors[1]), marker(`SCHEME ${tag}`, colors[2])]);
    return { bytes: { o, d, f }, images: [
      { kind: 'overview', photoId: await upload(o, `01_${tag}.png`) },
      { kind: 'dimensions', photoId: await upload(d, `02_${tag}.png`) },
      { kind: 'foundation', photoId: await upload(f, `03_${tag}.png`) },
    ] };
  }
  const importUrl = (pid: unknown) => `/api/products/${pid}/passport-import`;
  async function context(pid: unknown, t = token) { const r = await http().get(`${importUrl(pid)}-context`).set(auth(t)); return { status: r.status, token: r.body?.contextToken as string | undefined }; }
  async function doImport(pid: unknown, images: Rec[], confirmed: Rec = {}, t = token, tok?: string) {
    const c = tok ?? (await context(pid, t)).token;
    const r = await http().post(importUrl(pid)).set(auth(t)).send({ contextToken: c, images, confirmed });
    return { status: r.status, body: r.body };
  }
  const passport = (id: unknown) => db().collection('productpassports').findOne({ _id: oid(id) });
  const kindsOf = (imgs: unknown) => ((imgs as Rec[]) ?? []).map(i => `${i.kind}:${String(i.photoId).slice(-6)}`);
  async function productLinks(pid: unknown) {
    return (await db().collection('productphotos').find({ productId: oid(pid), purpose: 'passport', deletedAt: null }).toArray()).map(l => `${l.kind}:${String(l.photoId).slice(-6)}`);
  }
  async function mkUser(role: string) {
    const username = `c173-${role}-${new Types.ObjectId()}`, password = 'c173-test-pass-1';
    const c = await http().post('/api/admin/users').set(auth()).send({ username, password, role });
    if (c.status !== 201) return { role, created: c.status, token: '' };
    const l = await http().post('/api/auth/login').send({ username, password });
    return { role, created: c.status, token: String(l.body.access ?? '') };
  }

  // фикстуры
  let orgA: Types.ObjectId, orgB: Types.ObjectId, anchor: Types.ObjectId, concrete: Types.ObjectId, urn: Types.ObjectId;
  let issuedId = '', issuedNumber = '';

  beforeAll(async () => {
    const uri = new URL(String(process.env.MONGO_URI));
    if (process.env.MONGO_DB_TEST !== 'datacore-test-c173' || !['localhost', '127.0.0.1'].includes(uri.hostname) || !['27173', '27174'].includes(uri.port)) throw new Error('C173: только локальные контейнеры c173-mongo (27173/27174), БД datacore-test-c173');
    if (!OUT) throw new Error('C173_OUT не задан');
    ctx = await createTestApp({ strictValidation: true });
    expect(ctx.connection.name).toBe('datacore-test-c173');
    app = ctx.app;
    token = (await loginAsAdmin(app)).access;
    orgA = (await db().collection('organizations').insertOne({ name: 'ООО «QA Альфа»', inn: '7700000001', isOurCompany: true, deletedAt: null })).insertedId;
    orgB = (await db().collection('organizations').insertOne({ name: 'ООО «QA Бета»', inn: '7700000002', isOurCompany: true, deletedAt: null })).insertedId;
    anchor = (await db().collection('dict_values').insertOne({ dict: 'passportInstall', code: 'anchor', name: 'Анкерное крепление', deletedAt: null })).insertedId;
    concrete = (await db().collection('dict_values').insertOne({ dict: 'passportInstall', code: 'concrete', name: 'Бетонирование', deletedAt: null })).insertedId;
    await db().collection('dict_values').insertOne({ dict: 'passportCategories', code: 'BLG', name: 'Благоустройство', requiredImages: 'dimensions', serviceLifeYears: '10', warrantyMonths: '12', deletedAt: null });
    urn = (await db().collection('products').insertOne({ name: 'Урна QA-1', sku: 'QA-URN-1', dimensions: { length: 335, width: 335, height: 711, unit: 'мм' }, weightKg: 19.5, purpose: 'Сбор мусора',
      passportDefaults: { passportCategory: 'BLG', installationTypeId: anchor, simpleDescription: { text: 'Урна для сбора мелкого мусора в местах отдыха.', partIds: [] } }, deletedAt: null, createdAt: new Date(), updatedAt: new Date() })).insertedId;
  });
  afterAll(async () => {
    if (OUT) await fs.writeFile(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
    await ctx?.cleanup();
  });

  it('A1 шаблон и образец не создают номер', async () => {
    const before = await db().collection('productpassports').countDocuments({});
    const tpl = await http().get(`/api/showcase/${urn}/passport-template`).set(auth());
    const preview = await app.get(PassportPdfService).preview(String(urn), { presentationVersion: 1, variant: 'short' }).catch(e => ({ error: String(e?.message ?? e) }));
    const pdf = 'buf' in preview ? await savePdf('A1-sample-short-no-scheme.pdf', preview.buf) : preview;
    rec('A1', { templateStatus: tpl.status, missing: tpl.body?.readiness?.missing?.map((m: Rec) => m.label), passportsBefore: before, passportsAfter: await db().collection('productpassports').countDocuments({}), pdf });
  });

  it('B0/PDF618 анкер без схемы: выпуск разрешён?', async () => {
    const [o, d] = await Promise.all([marker('OVERVIEW v1', '#cfe8ff'), marker('DIMENSIONS v1', '#ffe8b0')]);
    const ov = await upload(o, 'ov1.png'), dm = await upload(d, 'dm1.png');
    for (const [kind, photoId] of [['overview', ov], ['dimensions', dm]]) await http().post(`/api/products/${urn}/photos`).set(auth()).send({ purpose: 'passport', kind, photoId });
    const creationKey = randomUUID();
    const c1 = await http().post('/api/passports').set(auth()).send({ productId: String(urn), supplierOrgId: String(orgA), presentationVersion: 1, variant: 'short', creationKey });
    const c2 = await http().post('/api/passports').set(auth()).send({ productId: String(urn), supplierOrgId: String(orgA), presentationVersion: 1, variant: 'short', creationKey });
    issuedId = String(c1.body.id);
    const issueBody = { presentationVersion: 1, variant: 'short' };
    const [i1, i2] = await Promise.all([http().post(`/api/passports/${issuedId}/issue`).set(auth()).send(issueBody), http().post(`/api/passports/${issuedId}/issue`).set(auth()).send(issueBody)]);
    const p = await passport(issuedId);
    issuedNumber = String(p?.passportNumber ?? '');
    rec('B0', { create1: c1.status, create2: c2.status, sameIdOnRepeat: c1.body.id === c2.body.id, createError: c1.body?.message, issue: [i1.status, i2.status], issueErrors: [i1.body?.message, i2.body?.message, i1.body?.missing ?? i2.body?.missing],
      status: p?.status, number: issuedNumber, revision: p?.revision, images: kindsOf(p?.images), effective: kindsOf(p?.printSnapshot?.effectiveImages), requiredImages: p?.printSnapshot?.readiness?.requiredImages,
      liveForProduct: await db().collection('productpassports').countDocuments({ productId: urn, deletedAt: null }),
      pdfPages: await getPdf('B0-issued-r1-anchor-no-scheme.pdf', `/api/passports/${issuedId}/pdf?readOnly=1`),
      pdfBooklet: await getPdf('B0-issued-r1-booklet.pdf', `/api/passports/${issuedId}/pdf?readOnly=1&mode=print`) });
  });

  let set2: Awaited<ReturnType<typeof cadSet>>;
  it('B1 импорт Inventor → редакция с прежним номером, mounting у анкера', async () => {
    set2 = await cadSet('v2', ['#bfe3c0', '#f7d3a0', '#e0c0f0']);
    const before = await passport(issuedId);
    const r = await doImport(urn, set2.images, { dimensions: { length: 340, width: 340, height: 720, unit: 'мм' }, weightKg: 20.1 });
    const p = await passport(issuedId), prod = await db().collection('products').findOne({ _id: urn });
    rec('B1', { status: r.status, body: r.body, numberBefore: before?.passportNumber, numberAfter: p?.passportNumber, revision: p?.revision, revisions: (p?.revisions ?? []).map((x: Rec) => x.revision),
      oldImagesInHistory: kindsOf(p?.revisions?.[0]?.data?.images), oldPrintEffective: kindsOf(p?.revisions?.[0]?.data?.printSnapshot?.effectiveImages),
      images: kindsOf(p?.images), effective: kindsOf(p?.printSnapshot?.effectiveImages), passportDims: [p?.length, p?.width, p?.height, p?.weight], productDims: prod?.dimensions, productWeight: prod?.weightKg,
      productLinks: await productLinks(urn), pdf: await getPdf('B1-issued-r2-anchor-with-scheme.pdf', `/api/passports/${issuedId}/pdf?readOnly=1`),
      pdfFullQuery: await getPdf('B1-issued-r2-variant-full-query.pdf', `/api/passports/${issuedId}/pdf?readOnly=1&variant=full`),
      pdfBookletBw: await getPdf('B1-issued-r2-booklet-bw.pdf', `/api/passports/${issuedId}/pdf?readOnly=1&mode=print&bw=1`) });
  });

  it('B2 повтор: те же id и те же байты с новыми id — без новой редакции', async () => {
    const same = await doImport(urn, set2.images, { dimensions: { length: 340, width: 340, height: 720, unit: 'мм' }, weightKg: 20.1 });
    const aliases = [
      { kind: 'overview', photoId: await upload(set2.bytes.o, 'a1.png') },
      { kind: 'dimensions', photoId: await upload(set2.bytes.d, 'a2.png') },
      { kind: 'foundation', photoId: await upload(set2.bytes.f, 'a3.png') },
    ];
    const alias = await doImport(urn, aliases, {});
    const p = await passport(issuedId);
    rec('B2', { sameIds: [same.status, same.body?.status], sameBytesNewIds: [alias.status, alias.body?.status], revision: p?.revision, links: await productLinks(urn) });
  });

  it('B3 устаревший contextToken после чужой правки', async () => {
    const c = await context(urn);
    await http().patch(`/api/passports/${issuedId}`).set(auth()).send({ installedBy: 'Монтажник QA' });
    const set3 = await cadSet('v3', ['#ffd0d0', '#d0ffd0', '#d0d0ff']);
    const r = await doImport(urn, set3.images, {}, token, c.token);
    const p = await passport(issuedId);
    rec('B3', { status: r.status, message: r.body?.message, revision: p?.revision, images: kindsOf(p?.images) });
  });

  it('B4 удаление старых файлов и прежней редакции', async () => {
    const p = await passport(issuedId);
    const oldIds = ((p?.revisions?.[0]?.data?.images ?? []) as Rec[]).map(i => String(i.photoId));
    const del = [] as number[];
    for (const id of oldIds) del.push((await http().delete(`/api/photos/${id}`).set(auth())).status);
    const manager = await mkUser('manager');
    const revs = (p?.revisions ?? []).map((x: Rec) => x.revision);
    const rd = await http().delete(`/api/passports/${issuedId}/revisions/${revs[0]}`).set(auth(manager.token));
    const after = await passport(issuedId);
    rec('B4', { photoDeleteStatuses: del, managerCreated: manager.created, revisionsBefore: revs, revisionDeleteByManager: rd.status, revisionsAfter: (after?.revisions ?? []).map((x: Rec) => x.revision), revisionAfter: after?.revision });
  });

  it('B5 смена способа установки анкер→бетон: устаревшая анкерная схема', async () => {
    await db().collection('products').updateOne({ _id: urn }, { $set: { 'passportDefaults.installationTypeId': concrete, updatedAt: new Date() } });
    const set4 = await cadSet('v4', ['#eeeeee', '#ffffcc', '#ccffff']);
    const r = await doImport(urn, set4.images, { foundationDepth: 0 });
    const prod = await db().collection('products').findOne({ _id: urn });
    const creationKey = randomUUID();
    const d = await http().post('/api/passports').set(auth()).send({ productId: String(urn), supplierOrgId: String(orgB), presentationVersion: 1, variant: 'full', creationKey });
    const draft = d.body?.id ? await http().get(`/api/passports/${d.body.id}`).set(auth()) : null;
    const issued = d.body?.id ? await http().post(`/api/passports/${d.body.id}/issue`).set(auth()).send({ presentationVersion: 1, variant: 'full' }) : null;
    const p2 = d.body?.id ? await passport(d.body.id) : null;
    const p1 = await passport(issuedId);
    rec('B5', { importStatus: r.status, importBody: r.body, productLinks: await productLinks(urn), productDepth: prod?.passportDefaults?.foundationDepth,
      oldPassportImages: kindsOf(p1?.images), oldPassportRevision: p1?.revision,
      draft: { create: d.status, err: d.body?.message, effective: kindsOf(draft?.body?.effectiveImages), missing: draft?.body?.missing, issue: issued?.status, issueErr: issued?.body?.message, issueMissing: issued?.body?.missing,
        number: p2?.passportNumber, printEffective: kindsOf(p2?.printSnapshot?.effectiveImages), depth: p2?.foundationDepth },
      pdf: d.body?.id ? await getPdf('B5-concrete-full-depth0.pdf', `/api/passports/${d.body.id}/pdf?readOnly=1`) : null });
    if (d.body?.id) rec('B5-id', { concretePassportId: d.body.id });
  });

  it('C1 две строки одного заказа с одной моделью + закрытый договор + ручная правка', async () => {
    const urn2 = (await db().collection('products').insertOne({ name: 'Урна QA-2', sku: 'QA-URN-2', dimensions: { length: 400, width: 400, height: 800, unit: 'мм' }, weightKg: 22, purpose: 'Сбор мусора',
      passportDefaults: { passportCategory: 'BLG', installationTypeId: anchor, simpleDescription: { text: 'Урна QA-2.', partIds: [] } }, deletedAt: null, createdAt: new Date(), updatedAt: new Date() })).insertedId;
    const s = await cadSet('u2', ['#ddeeff', '#ffeedd', '#eeddff']);
    const first = await doImport(urn2, s.images, {});
    const order = (await db().collection('salesorders').insertOne({ number: 'QA-101', stage: 'production', customerName: 'Заказчик QA', supplierOrgId: orgA, deletedAt: null, createdAt: new Date(), updatedAt: new Date() })).insertedId;
    const lines = (await db().collection('incomes').insertMany([1, 2].map(n => ({ orderId: order, productId: urn2, name: 'Урна QA-2', qty: 1, amount: 1000, supplierOrgId: orgA, deletedAt: null, createdAt: new Date(), updatedAt: new Date(), note: `строка ${n}` })))).insertedIds;
    const out: Rec[] = [];
    for (const lineId of Object.values(lines)) {
      const c = await http().post('/api/passports').set(auth()).send({ productId: String(urn2), incomeId: String(lineId), salesOrderId: String(order), supplierOrgId: String(orgA), presentationVersion: 1, variant: 'short', creationKey: randomUUID() });
      const i = c.body?.id ? await http().post(`/api/passports/${c.body.id}/issue`).set(auth()).send({ presentationVersion: 1, variant: 'short' }) : null;
      const p = c.body?.id ? await passport(c.body.id) : null;
      out.push({ line: String(lineId).slice(-6), create: c.status, err: c.body?.message, issue: i?.status, issueErr: i?.body?.message, number: p?.passportNumber, incomeId: String(p?.incomeId ?? '').slice(-6) });
    }
    const orderPdf = await getPdf('C1-order-all-pages.pdf', `/api/passports/order/${order}/pdf?readOnly=1`);
    const orderBooklet = await getPdf('C1-order-booklet.pdf', `/api/passports/order/${order}/pdf?readOnly=1&mode=print`);
    await db().collection('salesorders').updateOne({ _id: order }, { $set: { stage: 'closed', updatedAt: new Date() } });
    const ids = (await db().collection('productpassports').find({ productId: urn2, incomeId: { $exists: true } }).toArray()).map(p => p);
    const s2 = await cadSet('u2b', ['#aaccee', '#eeccaa', '#ccaaee']);
    const closedImport = await doImport(urn2, s2.images, { weightKg: 23 });
    const manager = await mkUser('manager');
    const patch = ids[0] ? await http().patch(`/api/passports/${ids[0]._id}`).set(auth(manager.token)).send({ installedBy: 'Правка после закрытия' }) : null;
    const afterPatch = ids[0] ? await passport(ids[0]._id) : null;
    const revDel = afterPatch?.revisions?.length ? await http().delete(`/api/passports/${ids[0]._id}/revisions/${afterPatch.revisions[0].revision}`).set(auth(manager.token)) : null;
    rec('C1', { firstImport: first.status, lines: out, orderPdf, orderBooklet, closedImport: { status: closedImport.status, skipped: closedImport.body?.skipped, warnings: closedImport.body?.warnings },
      manualPatchOnClosed: { status: patch?.status, err: patch?.body?.message, revision: afterPatch?.revision, installedBy: afterPatch?.installedBy }, revisionDeleteOnClosed: revDel?.status ?? null });
  });

  it('C2 права: роли и машинные ключи на импорт', async () => {
    const s = await cadSet('rb', ['#f0f0f0', '#e0e0e0', '#d0d0d0']);
    const out: Rec[] = [];
    for (const role of ['user', 'accountant', 'manager', 'director']) {
      const u = await mkUser(role);
      const c = u.token ? await context(urn, u.token) : { status: 0 };
      const r = u.token ? await http().post(importUrl(urn)).set(auth(u.token)).send({ contextToken: 'x', images: s.images, confirmed: {} }) : { status: 0, body: {} };
      out.push({ role, created: u.created, context: c.status, import: r.status });
    }
    for (const [label, scope] of [['read', { access: 'read' }], ['write', { access: 'write' }], ['legacy', undefined]] as const) {
      const k = await http().post('/api/desktop/pairing-keys').set(auth()).send({ apiBaseUrl: 'http://localhost', label: `c173-${label}`, ...(scope ? { scope } : {}) });
      const key = String(k.body.apiKey ?? '');
      const c = await http().get(`${importUrl(urn)}-context`).set(auth(key));
      const r = await http().post(importUrl(urn)).set(auth(key)).send({ contextToken: c.body?.contextToken ?? 'x', images: s.images, confirmed: {} });
      const up = await http().post('/api/photos/upload?purpose=passport').set(auth(key)).attach('file', s.bytes.o, { filename: 'k.png', contentType: 'image/png' });
      out.push({ key: label, issued: k.status, context: c.status, import: r.status, importStatus: r.body?.status, upload: up.status });
    }
    rec('C2', { matrix: out });
  });

  it('C3 параллельные импорты с одним контекстом', async () => {
    const c = await context(urn);
    const a = await cadSet('pa', ['#ff9999', '#99ff99', '#9999ff']), b = await cadSet('pb', ['#ffcc99', '#99ffcc', '#cc99ff']);
    const before = await passport(issuedId);
    const [ra, rb] = await Promise.all([doImport(urn, a.images, {}, token, c.token), doImport(urn, b.images, {}, token, c.token)]);
    const after = await passport(issuedId);
    rec('C3', { statuses: [ra.status, rb.status], bodies: [ra.body?.status ?? ra.body?.message, rb.body?.status ?? rb.body?.message], revisionBefore: before?.revision, revisionAfter: after?.revision, links: await productLinks(urn) });
  });

  it('C4 DTO: NaN/Infinity/0/единицы', async () => {
    const s = await cadSet('dto', ['#ffffff', '#fefefe', '#fdfdfd']);
    const cases: Array<[string, Rec]> = [
      ['dims0', { dimensions: { length: 0, width: 1, height: 1, unit: 'мм' } }], ['unitCm', { dimensions: { length: 1, width: 1, height: 1, unit: 'см' } }],
      ['weightNeg', { weightKg: -1 }], ['weightStr', { weightKg: '12' }], ['depthNull', { foundationDepth: null }], ['weightNull', { weightKg: null }], ['confirmedNull', null as unknown as Rec],
    ];
    const out: Rec[] = [];
    for (const [name, confirmed] of cases) { const r = await doImport(urn, s.images, confirmed); out.push({ name, status: r.status, msg: Array.isArray(r.body?.message) ? r.body.message.join('; ').slice(0, 160) : r.body?.message }); }
    const four = await doImport(urn, [...s.images, s.images[0]], {});
    out.push({ name: 'fourImages', status: four.status });
    const raw = await http().post(importUrl(urn)).set(auth()).set('Content-Type', 'application/json').send('{"contextToken":"x","images":[],"confirmed":{"weightKg":1e999}}');
    out.push({ name: 'infinityJson', status: raw.status });
    rec('C4', { cases: out });
  });
});
