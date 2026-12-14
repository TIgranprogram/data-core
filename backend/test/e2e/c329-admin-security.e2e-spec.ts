import request from 'supertest';
import { authHeader, loginAsAdmin } from '../setup/admin.fixture';
import { createTestApp, type TestContext } from '../setup/test-db';

const endpoint = '/api/health/security';

describe('C329 — контракт сводки безопасности', () => {
  let ctx: TestContext;
  let admin: string;
  let manager: string;
  const http = () => request(ctx.app.getHttpServer());

  beforeAll(async () => {
    ctx = await createTestApp({ strictValidation: true });
    admin = (await loginAsAdmin(ctx.app)).access;
    const user = { username: 'c329-fixture-manager', password: 'local-fixture-password' };
    await http().post('/api/admin/users').set(authHeader(admin))
      .send({ ...user, role: 'manager' }).expect(201);
    manager = (await http().post('/api/auth/login').send(user).expect(200)).body.access;
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('только администратор получает сводку', async () => {
    await http().get(endpoint).expect(401);
    await http().get(endpoint).set(authHeader(manager)).expect(403);
    const result = await http().get(endpoint).set(authHeader(admin)).expect(200);
    expect(result.body).toEqual(expect.objectContaining({ days: 1, items: expect.any(Array) }));
    expect(result.body.totals).toEqual(expect.objectContaining({
      c401: 1, c403: 1, c401Health: 1, loginFail: 0,
    }));
    expect(result.body.alerts).toEqual([]);
    const indexes = await ctx.connection.collection('security_events').indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { expireAt: 1 }, expireAfterSeconds: 0 }));
  });

  it('возвращает старые счётчики и исключает события вне календарного периода', async () => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const previousDay = new Date(now.getTime() - 86400_000).toISOString().slice(0, 10);
    const expireAt = new Date(now.getTime() + 30 * 86400_000);
    const ip = '192.0.2.31';
    await ctx.connection.collection('security_events').insertMany([
      { day, ip, c401: 4, c403: 1, c404: 2, loginFail: 0, expireAt },
      { day: previousDay, ip, c401: 8, c403: 0, c404: 0, loginFail: 0, expireAt },
    ]);
    const read = (days: number) => http().get(endpoint).set(authHeader(admin)).query({ days }).expect(200);

    const today = (await read(1)).body;
    expect(today.from).toBe(day + 'T00:00:00.000Z');
    expect(today.items).toContainEqual(expect.objectContaining({
      ip, total: 7, c401: 4, c403: 1, c404: 2, loginFail: 0,
      requests: null, lastFailureAt: null,
    }));
    expect(today.alerts).toEqual([]);
    const week = (await read(7)).body;
    expect(week.items).toContainEqual(expect.objectContaining({ ip, total: 15, c401: 12 }));
    expect(week.to).toBe(today.to);
  });
  it('показывает ограничение выдачи и сохраняет приоритет адресов с отказами входа', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const expireAt = new Date(Date.parse(day) + 30 * 86400_000);
    const focus = '198.51.100.31';
    await ctx.connection.collection('security_events').insertMany([
      ...Array.from({ length: 205 }, (_, i) => ({ day, ip: '203.0.113.' + (i + 1), c404: 50, expireAt })),
      { day, ip: focus, c401: 1, loginFail: 1, expireAt },
    ]);
    const result = await http().get(endpoint).set(authHeader(admin)).expect(200);
    expect(result.body.items).toHaveLength(200);
    expect(result.body.items).toContainEqual(expect.objectContaining({ ip: focus }));
    expect(result.body.coverage).toEqual(expect.objectContaining({ partial: true, sourcesTruncated: true }));
    expect(result.body.totals.c404).toBe(205 * 50 + 2);
    expect(result.body.alerts).toEqual([]);
  });

  it('сохраняет дневной отказ при штатном закрытии и читает его после повторного запуска', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const persistedHealth401 = async () => {
      const rows = await ctx.connection.collection('security_events').aggregate<{ count: number }>([
        { $match: { day, batch: { $exists: true } } },
        { $group: { _id: null, count: { $sum: '$totals.counters.c401Health' } } },
      ]).toArray();
      return rows[0]?.count ?? 0;
    };
    const before = await persistedHealth401();
    await http().get(endpoint).expect(401);
    await ctx.app.close();
    ctx = await createTestApp({ strictValidation: true, preserveDatabase: true });

    expect(await persistedHealth401()).toBe(before + 1);
    const result = await http().get(endpoint).set(authHeader(admin)).expect(200);
    expect(result.body.totals.c401).toBeGreaterThanOrEqual(before + 1);
    expect(result.body.alerts).toEqual([]);
  });

});
