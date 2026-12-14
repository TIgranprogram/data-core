import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import type { Connection } from 'mongoose';
import { SecurityMiddleware, SecurityService } from './security';
import { normalizedAddress, securityAddress, securityRoute, SecurityTracker } from './security-tracker';

const ip = '192.0.2.1';
const at = Date.parse('2026-12-14T23:59:30Z');

describe('C329 · наблюдение за отказами API', () => {
  it('различает вход, сессию, фоновые маршруты и ограничение частоты', () => {
    const tracker = new SecurityTracker();
    expect(securityRoute('POST', '/api/auth/login?unused=value')).toEqual({ api: true, kind: 'login' });
    expect(securityRoute('POST', '/api/unrelated/auth/login')).toEqual({ api: true, kind: 'other' });
    expect(securityRoute('GET', '/api/auth/login')).toEqual({ api: true, kind: 'other' });
    expect(securityRoute('POST', '/app/auth/login')).toEqual({ api: false, kind: 'other' });
    expect(securityRoute('POST', '/api/auth/refresh').kind).toBe('refresh');
    expect(securityRoute('GET', '/api/health/ready').kind).toBe('health');
    tracker.record(ip, 401, 'login', false, at);
    tracker.record(ip, 429, 'login', false, at);
    tracker.record(ip, 401, 'refresh', true, at);
    tracker.record(ip, 401, 'health', true, at);
    tracker.record(ip, 401, 'other', false, at);
    tracker.record(ip, 404, 'other', false, at + 60_000);
    const rows = tracker.drain()!.rows;
    expect(rows.filter(row => !row.ip).map(row => [row.day, row.counters.requests])).toEqual([
      ['2026-12-14', 5], ['2026-12-15', 1],
    ]);
    expect(rows[1].counters).toMatchObject({
      loginFail: 1, loginLimited: 1, c401: 4, c429: 1,
      c401Refresh: 1, c401Health: 1, c401Other: 1, c401Authorized: 2,
    });
    expect(tracker.drain()).toBeNull();
  });

  it('не хранит адрес без отказов и сохраняет объём до первого отказа в том же дне', () => {
    const tracker = new SecurityTracker();
    tracker.record(ip, 200, 'other', false, at);
    expect(tracker.drain()!.rows.map(row => row.ip)).toEqual([undefined]);
    tracker.record(ip, 403, 'other', false, at);
    expect(tracker.drain()!.rows[1]).toMatchObject({ ip, requestsKnown: true, counters: { requests: 2, c403: 1 } });
    tracker.record(ip, 200, 'other', false, at);
    expect(tracker.drain()!.rows[1].counters.requests).toBe(1);
  });

  it('сохраняет приоритетный отказ входа при полном пуле фоновых адресов', () => {
    const tracker = new SecurityTracker();
    for (let n = 0; n < 2_000; n++) tracker.record('2001:db8::' + n.toString(16), 404, 'other', false, at);
    for (let n = 0; n < 5; n++) tracker.record(ip, 401, 'login', false, at + n);
    tracker.record('192.0.2.2', 404, 'other', false, at);
    const rows = tracker.drain()!.rows;
    expect(rows[0]).toMatchObject({ partial: true, counters: { c404: 2_001, loginFail: 5 } });
    expect(rows.find(row => row.ip === ip)).toMatchObject({ requestsKnown: false, counters: { loginFail: 5 } });
    expect(tracker.recentFailures(at + 6).get(ip)?.count).toBe(5);
    expect(tracker.recentFailures(Date.parse('2026-12-15T00:08:59.999Z')).get(ip)?.count).toBe(5);
    expect(tracker.recentFailures(Date.parse('2026-12-15T00:09:00Z')).has(ip)).toBe(false);
  });

  it('проверяет IPv4, IPv6 и не принимает непроверенные строки', () => {
    expect(normalizedAddress('::ffff:c000:201')).toBe(ip);
    expect(normalizedAddress('::FFFF:192.0.2.1')).toBe(ip);
    expect(normalizedAddress('2001:0DB8:0000::0001')).toBe('2001:db8::1');
    expect(normalizedAddress('anything')).toBeNull();
    const peer = '2001:db8::2';
    expect(securityAddress(peer, ip, false)).toEqual({ ip: peer, unverifiedProxy: false });
    expect(securityAddress(peer, ip, true)).toEqual({ ip: null, unverifiedProxy: true });
    expect(securityAddress(peer, ip, true, '2001:0db8:0::2')).toEqual({ ip, unverifiedProxy: false });
    expect(securityAddress('::ffff:127.0.0.1', ip, true)).toEqual({ ip, unverifiedProxy: false });
    expect(securityAddress('::1', undefined, true)).toEqual({ ip: null, unverifiedProxy: true });
  });

  it('не дублирует запись при одновременных отчётах и повторяет тот же снимок после сбоя', async () => {
    const middleware = new SecurityMiddleware();
    const response = Object.assign(new EventEmitter(), { statusCode: 404 });
    middleware.use({
      method: 'GET', url: '/api/test', socket: { remoteAddress: ip }, headers: {},
    } as Request, response as unknown as Response, jest.fn());
    response.emit('finish');
    response.emit('finish');
    let release!: () => void;
    const firstWrite = new Promise<void>(resolve => { release = resolve; });
    const bulkWrite = jest.fn().mockImplementationOnce(async () => { await firstWrite; throw new Error('test'); })
      .mockResolvedValue(undefined);
    const db = { collection: () => ({ bulkWrite, createIndex: jest.fn().mockResolvedValue(undefined) }) };
    const service = new SecurityService({ db } as unknown as Connection);
    try {
      const first = service.flush();
      expect(service.flush()).toBe(first);
      release();
      await first;
      expect(bulkWrite).toHaveBeenCalledTimes(1);
      const failures = await service.report(1);
      expect(failures.coverage.reasons).toContain('read_unavailable');
      expect(bulkWrite).toHaveBeenCalledTimes(2);
      expect(bulkWrite.mock.calls[0]).toEqual(bulkWrite.mock.calls[1]);
      expect(bulkWrite.mock.calls[0][0][0].updateOne.update.$set.totals.counters.requests).toBe(1);
    } finally { await service.onModuleDestroy(); }
  });
  it('при штатной остановке дописывает запрос, завершившийся во время записи', async () => {
    function finish() {
      const response = Object.assign(new EventEmitter(), { statusCode: 404 });
      new SecurityMiddleware().use({
        method: 'GET', url: '/api/test', socket: { remoteAddress: ip }, headers: {},
      } as Request, response as unknown as Response, jest.fn());
      response.emit('finish');
    }
    let release!: () => void;
    const writing = new Promise<void>(resolve => { release = resolve; });
    const bulkWrite = jest.fn().mockReturnValueOnce(writing).mockResolvedValue(undefined);
    const db = { collection: () => ({ bulkWrite, createIndex: jest.fn().mockResolvedValue(undefined) }) };
    const service = new SecurityService({ db } as unknown as Connection);

    finish();
    const first = service.flush();
    finish();
    const stopping = service.onModuleDestroy();
    release();
    await Promise.all([first, stopping]);

    expect(bulkWrite).toHaveBeenCalledTimes(2);
    const saved = bulkWrite.mock.calls.map(([batch]) => batch[0].updateOne.update.$set.totals.counters.requests);
    expect(saved).toEqual([1, 1]);
  });

});
