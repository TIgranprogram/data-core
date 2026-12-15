import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { Types } from 'mongoose';
import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const { chromium } = require('../../../tools/design-checks/node_modules/playwright-core');
const mime: Record<string, string> = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const requests = '/api/supply/requests', invoices = '/api/supply/invoices', baskets = '/api/supply/baskets';
const oid = (id: string) => new Types.ObjectId(id);
type Line = { id: string; num: number };
type Origin = { basketId: string; operationId: string };

describe('C335 · самостоятельные черновики без утраты происхождения', () => {
  let ctx: TestContext;
  let access: string, auth: ReturnType<typeof authHeader>, supplierId: string, materialId: string;
  const api = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const read = async (path: string) => (await api().get(path).set(auth).expect(200)).body;

  beforeAll(async () => {
    const uri = new URL(process.env.MONGO_URI ?? 'mongodb://invalid');
    const name = process.env.MONGO_DB_TEST ?? '';
    if (uri.hostname !== '127.0.0.1' || !/^datacore-test-[a-zA-Z0-9-]+$/.test(name) ||
        uri.pathname !== '/' + name || uri.searchParams.get('replicaSet') !== 'rs0' ||
        uri.searchParams.get('directConnection') !== 'true') throw new Error('Нужна одноразовая учебная MongoDB');
    ctx = await createTestApp({ strictValidation: true });
    access = (await loginAsAdmin(ctx.app)).access;
    auth = authHeader(access);
    supplierId = String((await db().collection('organizations').insertOne({ name: 'Учебный поставщик C335', inn: '9900033591' })).insertedId);
    materialId = (await api().post('/api/stock/items').set(auth)
      .send({ name: 'Учебный крепёж', categoryName: 'Крепёж C335', unit: 'шт' }).expect(201)).body.id;
  }, 120000);

  afterAll(async () => { await ctx?.cleanup(); });

  async function line(name: string, qty: number, priceHint?: number): Promise<Line> {
    return (await api().post(requests).set(auth).send({ title: name, supplierId, materialId, qty, unit: 'шт', article: name,
      ...(priceHint === undefined ? {} : { priceHint }) }).expect(201)).body;
  }

  async function freeDraft(lines: Line[], legacy = false): Promise<string> {
    // Обычная кнопка «Заказал у поставщика» использует этот маршрут.
    const id = (await api().post(invoices).set(auth).send({ requestIds: lines.map(row => row.id) }).expect(201)).body.items[0].id;
    const rows = db().collection('supplyrequests');
    expect(await rows.countDocuments({ _id: { $in: lines.map(row => oid(row.id)) }, freeDraftOriginInvoiceId: oid(id) })).toBe(lines.length);
    if (legacy) await rows.updateMany({ _id: { $in: lines.map(row => oid(row.id)) } }, { $unset: { freeDraftOriginInvoiceId: '' } });
    return id;
  }

  async function basketDraft(lines: Line[]) {
    const created = (await api().post(baskets).set(auth).send({ rows: [], name: 'Учебная исходная корзина' }).expect(201)).body;
    const ids = lines.map(row => row.id), operationId = randomUUID();
    await api().post(baskets + '/request-move').set(auth)
      .send({ target: { id: created.id, revision: created.revision }, requestIds: ids }).expect(200);
    const current = await read(baskets + '/' + created.id);
    const result = await api().post(baskets + '/' + created.id + '/order').set(auth)
      .send({ revision: current.revision, operationId, selection: 'requests', items: [], requestIds: ids }).expect(200);
    return { id: result.body.invoiceIds[0] as string, origin: { basketId: created.id as string, operationId } };
  }

  async function command(source: string, targetId: string, moveRequestIds: string[], origin?: Origin) {
    const base = { mode: 'basketDraft', targetId,
      ...(origin ? { sourceBasketId: origin.basketId, sourceOperationId: origin.operationId } : {}) };
    const plan = (await api().get(invoices + '/' + source + '/merge-preview').set(auth)
      .query({ ...base, moveRequestIds: moveRequestIds.join(',') }).expect(200)).body;
    return { ...base, moveRequestIds, operationId: randomUUID(), sourceVersion: plan.source.version,
      targetVersion: plan.target.version, sourceRequestIds: plan.source.requestIds, targetRequestIds: plan.target.requestIds };
  }

  const merge = (id: string, body: object) => api().post(invoices + '/' + id + '/merge').set(auth).send(body);
  const returnLine = async (id: string, row: Line) => {
    const invoice = await read(invoices + '/' + id);
    return api().post(invoices + '/' + id + '/return-basket-lines').set(auth).send({ sourceVersion: invoice.version,
      sourceRequestIds: invoice.requests.map((line: Line) => line.id), moveRequestIds: [row.id], operationId: randomUUID() }).expect(200);
  };

  it('часть свободных строк переходит в самостоятельный черновик, затем переносится корзинная строка и возвращается свободная', async () => {
    const a = await line('Свободная A', 10), b = await line('Свободная B', 2, 200);
    const existing = await line('Самостоятельная цель', 7, 700), basketLine = await line('Корзинная строка', 5, 500);
    // Вариант без счёта после прямой правки статуса должен остаться доступным старому пути.
    await api().patch(requests + '/' + a.id).set(auth).send({ statusLabel: '⚙️ В работе' }).expect(200);
    expect(await read(requests + '/' + a.id)).toMatchObject({ status: 'ordered' });
    expect((await read(requests + '/' + a.id)).invoiceId).toBeFalsy();
    const source = await freeDraft([a, b], true), target = await freeDraft([existing], true);
    const ordered = await basketDraft([basketLine]);
    const req = await command(source, target, [a.id]);
    const prior = await read(invoices + '/' + source);
    await merge(source, { ...req, targetVersion: req.targetVersion + 1 }).expect(409);
    expect((await read(invoices + '/' + source)).requests).toEqual(prior.requests);
    await merge(source, req).expect(200);
    await merge(source, req).expect(200);
    expect(await db().collection('supplyrequests').countDocuments({ _id: oid(b.id), freeDraftOriginInvoiceId: oid(source) })).toBe(1);
    expect(await db().collection('supplyrequests').countDocuments({ _id: { $in: [oid(a.id), oid(existing.id)] }, freeDraftOriginInvoiceId: oid(target) })).toBe(2);
    await merge(source, { ...req, moveRequestIds: [b.id] }).expect(409);
    expect((await read(invoices + '/' + source)).requests).toMatchObject([{ id: b.id, qty: 2 }]);
    await merge(ordered.id, await command(ordered.id, target, [basketLine.id], ordered.origin)).expect(200);
    const current = await read(invoices + '/' + target);
    expect(current.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: existing.id, qty: 7 }), expect.objectContaining({ id: a.id, qty: 10 }),
      expect.objectContaining({ id: basketLine.id, qty: 5, basketOrder: expect.objectContaining({ id: ordered.origin.basketId }) }),
    ]));
    const back = await command(target, source, [a.id]);
    await merge(target, back).expect(200);
    expect((await returnLine(source, a)).body.basketId).toBeNull();
    expect((await read(requests + '/' + a.id)).invoiceId).toBeFalsy();
  });

  it('не заменяет утраченные доказательства отсутствием корзины в выдаче', async () => {
    const free = await line('Без подтверждения свободной заявки', 10);
    const source = await freeDraft([free], true);
    const targetLine = await line('Доступная цель проверки', 2, 200);
    const target = await freeDraft([targetLine]);
    await db().collection('auditlogs').deleteOne({ action: 'supply.request.created', entityId: oid(free.id) });
    await api().get(invoices + '/' + source + '/merge-preview').set(auth)
      .query({ mode: 'basketDraft', targetId: target }).expect(409);
    expect((await read(invoices + '/' + source)).requests).toMatchObject([{ id: free.id, qty: 10 }]);
    expect((await read(invoices + '/' + target)).requests).toMatchObject([{ id: targetLine.id, qty: 2 }]);
  });

  it('повтор кнопки по корзинному счёту не становится доказательством после утраты квитанции', async () => {
    const item = await line('Партия без квитанции', 4, 400);
    const source = await basketDraft([item]);
    const opposite = await line('Цель проверки квитанции', 1, 100);
    const target = await freeDraft([opposite]);
    // Реплика старого поведения: повтор обычной кнопки аудируется как создание.
    const replay = await api().post(invoices).set(auth).send({ requestIds: [item.id] }).expect(201);
    expect(replay.body.items[0].id).toBe(source.id);
    expect(await db().collection('auditlogs').countDocuments({ action: 'supply.invoice.created',
      'details.after.items.id': source.id })).toBe(1);
    await db().collection('supplybaskets').updateOne({ _id: oid(source.origin.basketId) }, { $set: { orderReceipts: [] } });
    await api().get(invoices + '/' + source.id + '/merge-preview').set(auth)
      .query({ mode: 'basketDraft', targetId: target }).expect(409);
    const original = await read(invoices + '/' + source.id);
    await api().post(invoices + '/' + source.id + '/return-basket-lines').set(auth).send({
      sourceVersion: original.version, sourceRequestIds: [item.id], moveRequestIds: [item.id], operationId: randomUUID(),
    }).expect(409);
    expect((await read(invoices + '/' + source.id)).requests).toEqual(original.requests);
  });

  it('учитывает уцелевшее linkedRequestIds у повреждённой корзинной квитанции', async () => {
    const item = await line('Подтверждена только часть корзинной квитанции', 4, 400);
    const source = await freeDraft([item], true);
    const targetLine = await line('Цель проверки уцелевшей связи', 1, 100);
    const target = await freeDraft([targetLine]);
    await db().collection('supplybaskets').insertOne({ state: 'removed', orderReceipts: [{ linkedRequestIds: [item.id] }] });
    await api().get(invoices + '/' + source + '/merge-preview').set(auth)
      .query({ mode: 'basketDraft', targetId: target }).expect(409);
  });

  it.each(['light', 'dark', 'soft'])('мышь: старая самостоятельная строка к пяти из корзины и обратный перенос (%s)', async theme => {
    const free = await line('Учебная свободная ' + theme, 10);
    const source = await freeDraft([free], true);
    const original = await Promise.all([1, 2, 3, 4, 5].map(i => line('Учебная корзинная ' + theme + ' ' + i, i, 100 * i)));
    const photo = await db().collection('photos').insertOne({ entityType: 'SupplyRequest', entityId: oid(original[0].id),
      deletedAt: null, mimeType: 'image/svg+xml', storageUrl: '/uploads/c335-free-merge-fixture.svg' });
    await api().post(requests + '/' + original[0].id + '/photos').set(auth).send({ photoId: String(photo.insertedId) }).expect(200);
    const target = await basketDraft(original);
    const before = await read(invoices + '/' + target.id);
    const toBoard = await read(requests + '?status=ordered&basketOrigins=1');
    expect(toBoard.items.find((row: Line) => row.id === free.id)).toMatchObject({ invoiceCanAttach: true });
    expect(toBoard.items.find((row: Line) => row.id === free.id)).not.toHaveProperty('freeDraftOrigin');
    expect(toBoard.items.find((row: Line) => row.id === free.id)).not.toHaveProperty('basketOrder');

    const executablePath = [process.env.DESIGN_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1500 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
      page.setDefaultTimeout(7500);
      await page.addInitScript(({ access, theme }: { access: string; theme: string }) => {
        localStorage.setItem('dca_access', access);
        localStorage.setItem('dca_refresh', 'fixture');
        localStorage.setItem('dca_user', JSON.stringify({ role: 'admin', canMoney: true, requestCartCreate: true, sections: ['requests'] }));
        localStorage.setItem('dc-theme', theme);
      }, { access, theme });
      const base = 'http://127.0.0.1:' + ctx.app.getHttpServer().address().port;
      await page.route('**/*', async (route: any) => {
        const url = new URL(route.request().url());
        if (url.origin !== base) return route.abort();
        if (url.pathname === '/uploads/c335-free-merge-fixture.svg') return route.fulfill({ contentType: mime['.svg'],
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#6249a4"/></svg>' });
        if (!url.pathname.startsWith('/app/')) return route.continue();
        const path = url.pathname.slice('/app/'.length) || 'index.html';
        if (path.includes('..')) return route.abort();
        try { return await route.fulfill({ contentType: mime[extname(path)] || 'application/octet-stream', body: await readFile(resolve('pwa', path)) }); }
        catch { return route.fulfill({ status: 404 }); }
      });
      const writes: string[] = [];
      page.on('request', (req: any) => { if (req.method() !== 'GET' && /\/api\/supply\/(?:invoices|requests)/.test(req.url())) writes.push(req.url()); });
      await page.goto(base + '/app/#requests?view=board');
      expect(await page.locator('html').getAttribute('data-theme')).toBe(theme);
      const from = page.locator('[data-ordered-invoice="' + source + '"]');
      const to = page.locator('[data-ordered-invoice="' + target.id + '"]');
      const group = from.locator('.request-basket-group > summary');
      await group.click();
      expect(await group.evaluate((el: HTMLElement) => (el.parentElement as HTMLDetailsElement).open)).toBe(false);
      const inner = theme === 'light' ? to.locator('[data-basket-order] > .k-headbar').first()
        : theme === 'dark' ? to.locator('[data-basket-order] .request-basket-position-head').first()
          : to.locator(':scope > .t-meta');
      await group.scrollIntoViewIfNeeded();
      await inner.scrollIntoViewIfNeeded();
      const p1 = await group.boundingBox(), p2 = await inner.boundingBox();
      const x1 = p1.x + p1.width * 0.6, y1 = p1.y + p1.height / 2;
      const x2 = p2.x + p2.width / 2, y2 = p2.y + p2.height / 2;
      expect(await group.evaluate((el: HTMLElement, pt: number[]) =>
        el.contains(document.elementFromPoint(pt[0], pt[1])), [x1, y1])).toBe(true);
      expect(await inner.evaluate((el: HTMLElement, pt: number[]) =>
        el.contains(document.elementFromPoint(pt[0], pt[1])), [x2, y2])).toBe(true);
      await page.mouse.move(x1, y1);
      await page.mouse.down();
      await page.mouse.move(x2, y2, { steps: 14 });
      await to.locator('xpath=self::*[contains(concat(" ", normalize-space(@class), " "), " drop ")]').waitFor();
      if (process.env.C335_FREE_EVIDENCE) {
        await mkdir(process.env.C335_FREE_EVIDENCE, { recursive: true });
        await page.screenshot({ path: resolve(process.env.C335_FREE_EVIDENCE, 'drop-' + theme + '.png') });
      }
      const [response] = await Promise.all([
        page.waitForResponse((response: any) => response.url().endsWith(invoices + '/' + source + '/merge')),
        page.mouse.up(),
      ]);
      expect((await response.json()).targetInvoiceId).toBe(target.id);
      expect(response.status()).toBe(200);
      expect(writes).toEqual([base + invoices + '/' + source + '/merge']);
      await page.reload();
      await from.waitFor({ state: 'detached' });
      const combined = await read(invoices + '/' + target.id);
      expect(combined.requests).toHaveLength(6);
      expect(combined.amount).toBe(before.amount);
      for (const old of before.requests) expect(combined.requests.find((row: Line) => row.id === old.id)).toEqual(old);
      await to.getByRole('link', { name: '№' + free.num, exact: true }).waitFor();
      await page.goto(base + '/app/#requests?of=invoicecard&open=' + target.id);
      await page.getByRole('dialog').getByText('Учебная свободная ' + theme, { exact: false }).first().waitFor();
      await page.goto(base + '/app/#requests?view=board');
      const freeRow = to.locator('.request-basket-position-head').filter({ has: page.getByRole('link', { name: '№' + free.num, exact: true }) });
      const returnTarget = page.locator('.col[data-key="requested"] > .col-head');
      await freeRow.scrollIntoViewIfNeeded();
      const p3 = await freeRow.boundingBox(), p4 = await returnTarget.boundingBox();
      await page.mouse.move(p3.x + p3.width * 0.8, p3.y + p3.height / 2);
      await page.mouse.down();
      await page.mouse.move(p4.x + p4.width / 2, p4.y + p4.height / 2, { steps: 14 });
      const [returned] = await Promise.all([
        page.waitForResponse((response: any) => response.url().endsWith(invoices + '/' + target.id + '/return-basket-lines')),
        page.mouse.up(),
      ]);
      expect(returned.status()).toBe(200);
      expect((await returned.json()).basketId).toBeNull();
      expect((await read(requests + '/' + free.id)).invoiceId).toBeFalsy();
      expect((await read(invoices + '/' + target.id)).requests).toHaveLength(5);
    } finally { await browser.close(); }
  }, 90000);
});
