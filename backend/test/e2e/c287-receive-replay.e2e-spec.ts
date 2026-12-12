import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import request from 'supertest';
import { AuditService } from '../../src/modules/audit/audit.service';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

describe('C287 — повтор полной приёмки самостоятельной заявки', () => {
  let ctx: TestContext;
  let admin: string;
  let first: { id: string; token: string };
  let second: { id: string; token: string };

  const api = () => request(ctx.app.getHttpServer());
  const db = () => ctx.connection.db!;
  const oid = (id: string) => new Types.ObjectId(id);
  const post = (url: string, token = admin) => api().post(url).set(authHeader(token));
  const receipts = (id: string) => db().collection('auditlogs').find({
    action: 'supply.request.received', entityType: 'SupplyRequest', entityId: oid(id),
  }).sort({ createdAt: 1, _id: 1 }).toArray();
  async function manager(username: string, role = 'manager') {
    const password = 'TestC287-ReceiveReplay!';
    await post('/api/admin/users').send({ username, password, role }).expect(201);
    const { body } = await api().post('/api/auth/login').send({ username, password }).expect(200);
    return { id: body.user.id as string, token: body.access as string };
  }

  beforeAll(async () => {
    if (!/^datacore-test(?:-[a-z0-9-]+)?$/.test(process.env.MONGO_DB_TEST ?? 'datacore-test')) {
      throw new Error('C287: требуется отдельная тестовая база');
    }
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    first = await manager('c287-receive-first');
    second = await manager('c287-receive-second');
    expect(first.id).not.toBe(second.id);
  });

  afterAll(async () => { await ctx?.cleanup(); });

  async function fixture(suffix: string) {
    const { body: material } = await post('/api/stock/items').send({
      name: 'C287 приёмка ' + suffix, unit: 'м', categoryName: 'C287 крепёж', article: 'C287-M-' + suffix,
    }).expect(201);
    const addRequest = async (qty: number, article: string) => (await post('/api/supply/requests').send({
      materialId: material.id, title: material.name, unit: 'м', qty, article, clientUid: randomUUID(),
    }).expect(201)).body;
    const target = await addRequest(7.25, 'C287-A-' + suffix);
    const sibling = await addRequest(91, 'C287-B-' + suffix);
    const raw = (id: string) => db().collection('supplyrequests').findOne({ _id: oid(id) });
    const siblingBefore = await raw(sibling.id);
    expect(target.invoiceId).toBeFalsy();
    const url = '/api/supply/requests/' + target.id;
    const command = { clientUid: randomUUID(), qty: 7.25, toStock: true, costCenter: 'workshop' };
    const ledger = async () => {
      const rows = await receipts(target.id);
      for (const row of rows) expect(JSON.stringify(row.details)).not.toMatch(/"(receiveUid|privateReceiveReplay|clientUid)"/);
      return rows.map(row => ({ actor: String(row.userId), qty: row.details?.after?.receivedQty }));
    };
    const movements = db().collection('stockmovements');
    const moves = () => movements.find({ documentRef: 'SupplyRequest:' + target.id }).sort({ _id: 1 }).toArray();
    const readStock = async (token: string) => (await api().get('/api/stock/items/' + material.id)
      .set(authHeader(token)).expect(200)).body.quantity as number;
    const stockBefore = await readStock(first.token);
    const read = (token: string) => api().get(url).set(authHeader(token)).expect(200);
    const initial = await Promise.all([read(first.token), read(second.token)]);
    for (const entry of initial) expect(entry.body).toMatchObject({ qty: 7.25, unit: 'м', status: 'requested' });
    return { target, sibling, material, url, command, ledger, moves, raw, read, readStock, stockBefore, siblingBefore,
      snapshot: () => Promise.all([raw(target.id), raw(sibling.id), moves(), receipts(target.id),
        db().collection('storageitems').find({ materialId: oid(material.id) }).sort({ _id: 1 }).toArray()]),
      async assertState(actor = first.id) {
      const rows = await moves();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ type: 'in', materialId: oid(material.id), qty: 7.25, delta: 7.25, createdBy: oid(actor) });
      expect(await movements.countDocuments({ documentRef: 'SupplyRequest:' + sibling.id })).toBe(0);
      expect(await readStock(second.token)).toBe(stockBefore + 7.25);
      expect(await raw(sibling.id)).toEqual(siblingBefore);
      const reread = await Promise.all([read(first.token), read(second.token)]);
      for (const entry of reread) {
        expect(entry.body).toMatchObject({ id: target.id, materialId: material.id, article: target.article,
          qty: 7.25, status: 'received', receivedQty: 7.25, receivedTo: 'stock' });
        expect(entry.body).not.toHaveProperty('receiveUid');
        expect(entry.body).not.toHaveProperty('privateReceiveReplay');
      }
    } };
  }

  it('сохраняет успешный ответ без заголовка повтора и пишет событие приёмки один раз', async () => {
    const f = await fixture('repeat');
    const notes = 'Примечание до приёмки C287';
    await api().patch(f.url).set(authHeader(admin)).send({ notes }).expect(200);
    const saved = await post(f.url + '/receive', first.token).send(f.command).expect(200);
    const replay = await post(f.url + '/receive', first.token).send(f.command).expect(200);
    expect(replay.body).toEqual(saved.body);
    for (const response of [saved, replay]) {
      expect(response.body).toMatchObject({ id: f.target.id, status: 'received', receivedQty: 7.25, notes });
      expect(response.body).not.toHaveProperty('privateReceiveReplay');
    }
    await f.assertState();
    expect(await f.ledger()).toEqual([{ actor: first.id, qty: 7.25 }]);
    const history = await api().get('/api/audit-logs/record').set(authHeader(admin))
      .query({ entityType: 'SupplyRequest', entityId: f.target.id }).expect(200);
    const events = history.body.items as Array<{ action: string; changes: Array<{ field: string; to: unknown }> }>;
    expect(events.some(event => event.changes.some(change => change.field === 'notes' && change.to === notes))).toBe(true);
    const accepted = events.find(event => event.action === 'supply.request.received');
    const [auditEvent] = await receipts(f.target.id);
    expect(auditEvent).toMatchObject({ details: {
      before: { status: 'requested', qty: 7.25 },
      partial: true, after: { status: 'received', receivedQty: 7.25 }, meta: { qty: 7.25, toStock: true, partial: false },
    } });
    expect(accepted?.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'receivedQty', to: 7.25 })]));
    expect(accepted?.changes.map(change => change.field)).not.toContain('notes');
    const listed = await api().get('/api/supply/requests').set(authHeader(first.token))
      .query({ materialId: f.material.id }).expect(200);
    expect(listed.body.items.find((row: { id: string }) => row.id === f.target.id)).toMatchObject({ status: 'received' });
    expect(JSON.stringify(listed.body)).not.toContain('privateReceiveReplay');
    const meta = await api().get('/api/meta/schema').set(authHeader(admin)).expect(200);
    const model = meta.body.collections.find((item: { collection: string }) => item.collection === 'supplyrequests');
    expect(model.fields).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'materialId' })]));
    expect(JSON.stringify(model)).not.toContain('privateReceiveReplay');
    const raw = await api().get('/api/admin/collections/supplyrequests/docs').set(authHeader(admin))
      .query({ q: f.target.id }).expect(200);
    expect(raw.body.items).toHaveLength(1);
    expect(raw.body.items[0]).toMatchObject({ _id: f.target.id, privateReceiveReplay: '***' });
  });

  it('отклоняет изменённое количество под прежним clientUid без заголовка и не пишет аудит', async () => {
    const f = await fixture('mismatch');
    await post(f.url + '/receive', first.token).send(f.command).expect(200);
    const mismatch = await post(f.url + '/receive', first.token).send({ ...f.command, qty: 9.375 });
    await f.assertState();
    expect({ status: mismatch.status, events: await f.ledger() })
      .toEqual({ status: 409, events: [{ actor: first.id, qty: 7.25 }] });
  });

  it('не записывает второго менеджера автором уже завершённой приёмки с тем же clientUid', async () => {
    const f = await fixture('actor');
    await post(f.url + '/receive', first.token).send(f.command).expect(200);
    const replay = await post(f.url + '/receive', second.token).send(f.command);
    await f.assertState();
    expect({ status: replay.status, events: await f.ledger() })
      .toEqual({ status: 409, events: [{ actor: first.id, qty: 7.25 }] });
  });

  it('сохраняет 200 для совпадающего заголовка и 409 для его повторного использования с иным телом', async () => {
    const f = await fixture('header');
    const key = randomUUID();
    const send = (payload: object) => post(f.url + '/receive', first.token).set('Idempotency-Key', key).send(payload);
    const saved = await send(f.command).expect(200);
    expect((await send(f.command).expect(200)).body).toEqual(saved.body);
    expect((await send({ ...f.command, qty: 9.375 }).expect(409)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const newKey = randomUUID();
    await post(f.url + '/receive', first.token).set('Idempotency-Key', newKey).send(f.command).expect(200);
    await post(f.url + '/receive', first.token).set('Idempotency-Key', randomUUID())
      .send({ ...f.command, qty: 9.375 }).expect(409);
    await f.assertState();
    expect(await f.ledger()).toEqual([{ actor: first.id, qty: 7.25 }]);
  });

  it('проверяет текущую видимость той же заявки до ответа из общего кеша', async () => {
    const f = await fixture('scope');
    const materials = db().collection('materials');
    const original = await materials.findOne({ _id: oid(f.material.id) });
    expect(original?.categoryId).toBeTruthy();
    const { body: role } = await post('/api/roles').send({
      label: 'Приёмка своей категории C287', baseRole: 'manager', appSections: ['requests', 'stock'],
      stockCategoryIds: [String(original!.categoryId)],
    }).expect(201);
    const actor = await manager('c287-receive-scoped', role.name);
    await f.read(actor.token);
    const receive = (key: string) => post(f.url + '/receive', actor.token).set('Idempotency-Key', key).send(f.command);
    const key = randomUUID();
    await receive(key).expect(200);
    await f.assertState(actor.id);
    const { body: foreign } = await post('/api/stock/items').send({
      name: 'C287 недоступная позиция', unit: 'м', categoryName: 'C287 недоступная категория',
    }).expect(201);
    const foreignMaterial = await materials.findOne({ _id: oid(foreign.id) });
    expect(String(foreignMaterial?.categoryId)).not.toBe(String(original!.categoryId));
    await api().patch('/api/stock/items/' + f.material.id).set(authHeader(admin))
      .send({ categoryId: String(foreignMaterial!.categoryId) }).expect(200);
    await api().get(f.url).set(authHeader(actor.token)).expect(403);
    const moved = await f.snapshot();
    await receive(key).expect(403);
    await receive(randomUUID()).expect(403);
    await post(f.url + '/receive', actor.token).send(f.command).expect(403);
    expect(await f.snapshot()).toEqual(moved);
    expect(await f.ledger()).toEqual([{ actor: actor.id, qty: 7.25 }]);
  });

  it.each([true, false])('у двух одновременных сотрудников одна приёмка и один автор, общий UID=%s', async sameUid => {
    const f = await fixture(sameUid ? 'race-same' : 'race-distinct');
    const outcomes = await Promise.all([first, second].map((actor, index) =>
      post(f.url + '/receive', actor.token).send(index === 0 || sameUid ? f.command : { ...f.command, clientUid: randomUUID() })));
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual([200, 409]);
    const winner = outcomes[0].status === 200 ? first : second;
    await f.assertState(winner.id);
    expect(await f.ledger()).toEqual([{ actor: winner.id, qty: 7.25 }]);
  });

  it('ошибка после записи аудита откатывает аудит, заявку, приход и остаток; команда повторяема', async () => {
    const f = await fixture('audit-failure');
    const before = await f.snapshot();
    const audit = ctx.app.get(AuditService);
    const log = audit.log.bind(audit);
    let injected = false;
    const fail = jest.spyOn(audit, 'log').mockImplementation(async (entry, session) => {
      if (entry.action !== 'supply.request.received') return log(entry, session);
      expect(session?.inTransaction()).toBe(true);
      await log(entry, session);
      injected = true;
      throw new Error('Проверочный сбой после записи аудита приёмки');
    });
    try {
      await post(f.url + '/receive', first.token).send(f.command).expect(500);
    } finally { fail.mockRestore(); }
    expect(injected).toBe(true);
    expect(await f.snapshot()).toEqual(before);
    expect(await f.readStock(first.token)).toBe(f.stockBefore);
    await post(f.url + '/receive', first.token).send(f.command).expect(200);
    await f.assertState();
    expect(await f.ledger()).toEqual([{ actor: first.id, qty: 7.25 }]);
  });

  it.each(['rollback', 'cancel'] as const)('отмена %s очищает квитанцию, старый UID не проводит приход и новый UID работает', async mode => {
    const f = await fixture(mode);
    const key = randomUUID();
    const requestReceipt = () => post(f.url + '/receive', first.token);
    const saved = await requestReceipt().set('Idempotency-Key', key).send(f.command).expect(200);
    await f.assertState();
    const [receipt] = await f.moves();
    if (mode === 'rollback') {
      await post(f.url + '/rollback-receipt').send({ confirm: true, reason: 'Учебная отмена приёмки C287' }).expect(200);
    } else {
      await post('/api/stock/movements/' + receipt._id + '/cancel').expect(200);
      expect((await f.raw(f.target.id))?.status).toBe('received');
      const beforeStatusReset = await f.snapshot();
      await requestReceipt().send(f.command).expect(409);
      await requestReceipt().set('Idempotency-Key', randomUUID()).send(f.command).expect(409);
      expect(await f.snapshot()).toEqual(beforeStatusReset);
      await api().patch(f.url).set(authHeader(admin)).send({ statusLabel: '⚙️ В работе' }).expect(200);
    }
    const cancelled = await f.raw(f.target.id);
    expect(cancelled).not.toHaveProperty('receiveUid');
    expect(cancelled).not.toHaveProperty('privateReceiveReplay');
    expect(cancelled?.status).not.toBe('received');
    expect(await f.readStock(first.token)).toBe(f.stockBefore);
    const afterCancellation = await f.snapshot();
    await requestReceipt().send(f.command).expect(409);
    await requestReceipt().set('Idempotency-Key', randomUUID()).send(f.command).expect(409);
    const replay = await requestReceipt().set('Idempotency-Key', key).send(f.command);
    expect([200, 409]).toContain(replay.status);
    if (replay.status === 200) expect(replay.body).toEqual(saved.body);
    expect(await f.snapshot()).toEqual(afterCancellation);
    expect(await f.ledger()).toEqual([{ actor: first.id, qty: 7.25 }]);
    await post(f.url + '/receive', second.token).send({ ...f.command, clientUid: randomUUID() }).expect(200);
    expect(await f.readStock(second.token)).toBe(f.stockBefore + 7.25);
    const active = (await f.moves()).filter(move => !move.cancelledAt);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ createdBy: oid(second.id), qty: 7.25 });
    expect(await f.raw(f.sibling.id)).toEqual(f.siblingBefore);
    expect((await f.ledger()).map(row => row.actor).sort()).toEqual([first.id, second.id].sort());
  });

  it('исторический receiveUid без квитанции не подтверждает повтор полной складской приёмки', async () => {
    const f = await fixture('legacy');
    await post(f.url + '/receive', first.token).send(f.command).expect(200);
    const requests = db().collection('supplyrequests');
    const existing = await f.raw(f.target.id);
    expect(existing).toMatchObject({ receiveUid: f.command.clientUid, privateReceiveReplay: expect.any(Object) });
    await requests.updateOne({ _id: oid(f.target.id) }, { $unset: { privateReceiveReplay: '' } });
    const legacy = await f.snapshot();
    await post(f.url + '/receive', first.token).send(f.command).expect(409);
    await post(f.url + '/receive', first.token).set('Idempotency-Key', randomUUID()).send(f.command).expect(409);
    expect(await f.snapshot()).toEqual(legacy);
    await f.assertState();
    expect(await f.ledger()).toEqual([{ actor: first.id, qty: 7.25 }]);
  });

  it('части и остаток пишут по событию, повторы прежней части и остатка не добавляют событий', async () => {
    const f = await fixture('parts');
    const receive = (body: object) => post(f.url + '/receive', first.token).send(body).expect(200);
    const firstPart = { ...f.command, qty: 2, partial: true };
    await receive(firstPart);
    await receive({ ...firstPart, clientUid: randomUUID(), qty: 1 });
    await receive(firstPart);
    expect(await f.readStock(first.token)).toBe(f.stockBefore + 3);
    expect(await f.moves()).toHaveLength(2);
    // У завершения без qty исходное количество намерения равно остатку, а не накопленному приходу.
    const final = { clientUid: randomUUID(), costCenter: 'workshop' };
    const saved = await receive(final);
    expect(saved.body).toMatchObject({ receivedQty: 7.25, status: 'received' });
    expect((await receive(final)).body).toEqual(saved.body);
    await receive({ ...final, qty: 4.25 });
    await post(f.url + '/receive', first.token).send({ ...final, qty: 7.25 }).expect(409);
    expect(await f.readStock(first.token)).toBe(f.stockBefore + 7.25);
    expect(await f.moves()).toHaveLength(3);
    expect((await f.ledger()).map(row => row.qty).sort((a, b) => a - b)).toEqual([2, 3, 7.25]);
  });

  it('прямая приёмка сохраняет событие и повтор не пишет нового движения или события', async () => {
    const f = await fixture('direct');
    const payload = { ...f.command, toStock: false, costCenter: 'office' };
    const receive = () => post(f.url + '/receive', first.token).send(payload).expect(200);
    expect((await receive()).body).toMatchObject({ status: 'received', receivedTo: 'direct', receivedQty: 7.25, costCenter: 'office' });
    expect((await receive()).body).toMatchObject({ status: 'received', receivedTo: 'direct', receivedQty: 7.25 });
    expect(await f.moves()).toHaveLength(0);
    expect(await f.readStock(first.token)).toBe(f.stockBefore);
    expect(await f.ledger()).toEqual([{ actor: first.id, qty: 7.25 }]);
  });

  it('публичная приёмка счёта оставляет событие счёта, а внутренний приход не дублирует его событием заявки', async () => {
    const f = await fixture('invoice');
    const { insertedIds } = await db().collection('organizations').insertMany([
      { name: 'Поставщик приёмки C287', inn: '9900028701', type: ['supplier'], deletedAt: null },
      { name: 'Покупатель приёмки C287', inn: '9900028702', isOurCompany: true, deletedAt: null },
    ]);
    await api().patch(f.url).set(authHeader(admin))
      .send({ supplierId: String(insertedIds[0]), priceHint: 100 }).expect(200);
    const invoice = (await post('/api/supply/invoices').send({ requestIds: [f.target.id] }).expect(201)).body.items[0];
    const invoiceUrl = '/api/supply/invoices/' + invoice.id;
    await api().patch(invoiceUrl).set(authHeader(admin)).send({
      no: 'C287 приход', date: '2026-10-20', payerCompanyId: String(insertedIds[1]), issue: true,
    }).expect(200);
    expect((await post(invoiceUrl + '/receive').send({}).expect(200)).body.receivedCount).toBe(1);
    await post(invoiceUrl + '/receive').send({}).expect(409);
    expect(await f.moves()).toHaveLength(1);
    expect(await f.readStock(first.token)).toBe(f.stockBefore + 7.25);
    expect(await f.raw(f.sibling.id)).toEqual(f.siblingBefore);
    expect(await f.ledger()).toEqual([]);
    expect(await db().collection('auditlogs').countDocuments({
      action: 'supply.invoice.received', entityType: 'SupplyInvoice', entityId: oid(invoice.id),
    })).toBe(1);
  });
});
