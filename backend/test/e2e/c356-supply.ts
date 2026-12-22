import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { authHeader } from '../setup/admin.fixture';

export async function checkSupply(
  app: INestApplication, token: string, salesOrderId: string, relogin: () => Promise<string>,
  restrictedToken: string, payerCompanyId: string,
) {
  const http = () => request(app.getHttpServer());
  const auth = () => authHeader(token);
  const get = async (path: string) => (await http().get(path).set(auth()).expect(200)).body;
  const title = 'Болт C356';
  const materialId: string = (await http().post('/api/stock/items').set(auth())
    .send({ name: title, unit: 'шт', categoryName: 'Крепёж' }).expect(201)).body.id;
  const item = '/api/stock/items/' + materialId;
  expect(await get(item)).toMatchObject({ id: materialId, quantity: 0 });
  const requestId: string = (await http().post('/api/supply/requests').set(auth()).send({
    title, materialId, salesOrderId, qty: 6, unit: 'шт', priceHint: 420, supplierName: 'Поставщик C356',
  }).expect(201)).body.id;
  const requestIds = [requestId];
  const draft = (await http().post('/api/supply/invoices').set(auth()).send({ requestIds }).expect(201)).body;
  expect(draft.items).toHaveLength(1);
  const invoiceId: string = draft.items[0].id;
  const invoice = '/api/supply/invoices/' + invoiceId;
  const issue = { no: 'C356-1', date: '2026-12-18', payerCompanyId, issue: true };
  await http().patch(invoice).set(authHeader(restrictedToken)).send(issue).expect(403);
  expect(await get(invoice)).toMatchObject({ status: 'draft', amount: 420 });
  await http().patch(invoice).set(auth()).send(issue).expect(200);
  await http().post(invoice + '/receive').set(auth()).send({ requestIds }).expect(200);
  expect(await get(item)).toMatchObject({ id: materialId, quantity: 6 });

  // Первый ответ потерян. Остатка хватило бы и на вторую выдачу.
  const issueStock = () => http().post('/api/stock/batch').set(auth()).send({
    type: 'out', clientUid: 'c356-out-' + salesOrderId, salesOrderId, lines: [{ materialId, qty: 2 }],
  }).expect(201);
  await issueStock();
  token = await relogin();
  await issueStock();
  const verify = async () => {
    expect(await get(item)).toMatchObject({ id: materialId, quantity: 4 });
    expect(await get(invoice)).toMatchObject({ id: invoiceId, no: issue.no, amount: 420, requests: [{ id: requestId }] });
    expect(await get('/api/supply/requests/' + requestId)).toMatchObject({
      id: requestId, salesOrderId, materialId, invoiceId, status: 'received', receivedTo: 'stock', receivedQty: 6,
    });
    const moves = await get('/api/stock/movements?materialId=' + materialId);
    expect(moves.total).toBe(2);
    expect(moves.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ materialId, type: 'in', qty: 6, cancelledAt: null }),
      expect.objectContaining({ materialId, type: 'out', qty: 2, salesOrderId, salesOrderLineId: null, cancelledAt: null }),
    ]));
  };
  await verify();
  // Независимые материалы исключают конкуренцию за один и тот же остаток.
  const ids: string[] = [];
  for (const name of ['Шайба C356', 'Гайка C356']) {
    const id = (await http().post('/api/stock/items').set(auth())
      .send({ name, unit: 'шт', categoryName: 'Крепёж' }).expect(201)).body.id;
    await http().post('/api/stock/items/' + id + '/move').set(auth()).send({ type: 'in', qty: 3 }).expect(201);
    ids.push(id);
  }
  expect(ids[0]).not.toBe(ids[1]);
  const compete = (id: string) => http().post('/api/stock/batch').set(auth()).send({
    type: 'out', clientUid: 'c356-race-' + salesOrderId, salesOrderId, lines: [{ materialId: id, qty: 1 }],
  });
  const results = await Promise.all(ids.map(compete));
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const winner = results.findIndex(r => r.status === 201);
  await compete(ids[winner]).expect(201);
  await compete(ids[1 - winner]).expect(409);
  await http().post('/api/stock/items/' + ids[winner] + '/move').set(auth())
    .send({ type: 'in', qty: 1, clientUid: 'c356-race-' + salesOrderId }).expect(409);
  return async () => {
    await verify();
    for (const [i, id] of ids.entries()) {
      expect(await get('/api/stock/items/' + id)).toMatchObject({ id, quantity: i === winner ? 2 : 3 });
      const movements = await get('/api/stock/movements?materialId=' + id);
      expect(movements.total).toBe(i === winner ? 2 : 1);
      const outs = movements.items.filter((row: { type: string }) => row.type === 'out');
      expect(outs).toHaveLength(i === winner ? 1 : 0);
      if (i === winner) expect(outs[0]).toMatchObject({ materialId: id, qty: 1, salesOrderId, cancelledAt: null });
    }
  };
}
