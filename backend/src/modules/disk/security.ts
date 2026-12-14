import { Injectable, NestMiddleware, OnModuleDestroy } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Request, Response } from 'express';
import type { Connection, PipelineStage } from 'mongoose';
import {
  dayMs, midnight, normalizedAddress, SECURITY_ALERT, SECURITY_TTL_DAYS, SecurityTracker, securityAddress, securityCounters, securityRoute, utcDay,
} from './security-tracker';

export { SECURITY_TTL_DAYS } from './security-tracker';

const tracker = new SecurityTracker();
const SOURCE_LIMIT = 200;
const READ_TIMEOUT_MS = 4_000;
const fields = Object.keys(securityCounters()) as Array<keyof ReturnType<typeof securityCounters>>;
const historicFields = ['c401', 'c403', 'c404', 'loginFail'];
const sums = (prefix: string) => Object.fromEntries(fields.map(key => [key, { $sum: prefix + key }]));

interface ReportCounts extends Partial<Record<(typeof fields)[number], number>> {
  modern?: number;
  requestsUnknown?: number;
}

function reportCounts(row: ReportCounts = {}, hasLegacy = false) {
  return Object.fromEntries(fields.map(key => [key,
    historicFields.includes(key) ? row[key] ?? 0
      : row.modern && !(hasLegacy || key === 'requests' && row.requestsUnknown) ? row[key] ?? 0 : null,
  ]));
}

function reportPipeline(from: string, to: string, recentIps: string[]): PipelineStage[] {
  return [
    { $match: { day: { $gte: from, $lt: to } } },
    { $facet: {
      totals: [{ $group: {
        _id: null, ...Object.fromEntries(fields.map(key => [key, { $sum: {
          $cond: ['$batch', '$totals.counters.' + key, historicFields.includes(key) && key !== 'loginFail' ? '$' + key : 0],
        } }])),
        modern: { $sum: { $cond: ['$batch', 1, 0] } },
        legacy: { $max: { $cond: ['$batch', 0, 1] } },
        partial: { $max: '$totals.partial' }, unverifiedProxy: { $max: '$totals.unverifiedProxy' }, collectionStartedAt: { $min: '$totals.collectedAt' },
      } }],
      sources: [
        { $project: { rows: { $cond: ['$batch', '$sources', [{ ip: '$ip', counters: {
          c401: '$c401', c403: '$c403', c404: '$c404', loginFail: '$loginFail',
        }, requestsKnown: false }]] } } },
        { $unwind: '$rows' },
        { $match: { 'rows.ip': { $type: 'string' } } },
        { $set: { 'rows.ip': { $cond: [
          { $regexMatch: { input: '$rows.ip', regex: '^::ffff:[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+$', options: 'i' } },
          { $substrBytes: ['$rows.ip', 7, { $subtract: [{ $strLenBytes: '$rows.ip' }, 7] }] },
          '$rows.ip',
        ] } } },
        { $group: {
          _id: '$rows.ip', ...sums('$rows.counters.'),
          credentialRefusals: { $sum: { $cond: [{ $isNumber: '$rows.counters.requests' }, '$rows.counters.loginFail', 0] } },
          modern: { $sum: { $cond: [{ $isNumber: '$rows.counters.requests' }, 1, 0] } },
          requestsUnknown: { $max: { $cond: ['$rows.requestsKnown', 0, 1] } },
          legacy: { $max: { $cond: [{ $isNumber: '$rows.counters.requests' }, 0, 1] } },
          lastFailureAt: { $max: '$rows.lastFailureAt' },
        } },
        { $addFields: {
          total: { $add: ['$c401', '$c403', '$c404'] },
          recent: { $in: ['$_id', recentIps] },
        } },
        { $sort: { recent: -1, credentialRefusals: -1, loginLimited: -1, loginFail: -1, c429: -1, c403: -1, c401: -1, total: -1, _id: 1 } },
        { $limit: SOURCE_LIMIT + 1 },
      ],
    } },
  ];
}

@Injectable()
export class SecurityService implements OnModuleDestroy {
  private timer: NodeJS.Timeout;
  private activeFlush?: Promise<void>;
  private pending: ReturnType<SecurityTracker['drain']> = null;
  private writeUnavailable = false;
  private indexed = false;

  constructor(@InjectConnection() private readonly connection: Connection) {
    this.timer = setInterval(() => { void this.flush(); }, 5 * 60_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.flush();
    // Пока шла предыдущая запись, могли завершиться другие запросы.
    await this.flush();
  }

  private col() { return this.connection.db!.collection<{ _id: string } & Record<string, unknown>>('security_events'); }

  flush() {
    this.activeFlush ??= this.persist().finally(() => { this.activeFlush = undefined; });
    return this.activeFlush;
  }

  private async persist() {
    if (!this.connection.db) { this.writeUnavailable = true; return; }
    const retry = this.pending !== null;
    this.pending ??= tracker.drain();
    if (!this.pending) return;
    try {
      const col = this.col();
      if (!this.indexed) {
        await col.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 });
        await col.createIndex({ day: 1 });
        this.indexed = true;
      }
      const { id, rows } = this.pending;
      const days = rows.filter(row => !row.ip);
      // Повтор после таймаута заменяет тот же снимок, даже если Mongo уже его принял.
      await col.bulkWrite(days.map(totals => {
        const batch = id + ':' + totals.day;
        const sources = rows.filter(row => row.day === totals.day && row.ip);
        const expireAt = new Date(Date.parse(totals.day) + SECURITY_TTL_DAYS * dayMs);
        return { updateOne: { filter: { _id: batch }, update: { $set: { batch, day: totals.day, totals, sources, expireAt } }, upsert: true } };
      }), { ordered: true });
      this.pending = null;
      this.writeUnavailable = false;
      if (retry) await this.persist();
    } catch { this.writeUnavailable = true; }
  }

  async report(days: number) {
    await this.flush();
    const at = Date.now();
    const end = midnight(at) + dayMs;
    const from = utcDay(end - days * dayMs);
    const to = utcDay(end);
    const recent = tracker.recentFailures(at);
    const alerts = [...recent].filter(([, event]) => event.count >= SECURITY_ALERT.attempts)
      .sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last || a[0].localeCompare(b[0]))
      .slice(0, SOURCE_LIMIT + 1)
      .map(([ip, event]) => ({ ip, loginFail: event.count, lastFailureAt: new Date(event.last) }));
    const recentLoginTotal = tracker.recentLoginTotal(at);
    const overallLoginAlert = !alerts.length && recentLoginTotal >= SECURITY_ALERT.attempts ? { loginFail: recentLoginTotal } : null;
    const reasons: string[] = [];
    if (this.writeUnavailable) reasons.push('write_unavailable');
    if (tracker.lost(at)) reasons.push('lost_windows');
    let totals: ReportCounts & { legacy?: number; collectionStartedAt?: Date; partial?: boolean; unverifiedProxy?: boolean } = {};
    let sources: Array<ReportCounts & { _id: string; legacy?: number; total: number; credentialRefusals?: number; lastFailureAt?: Date }> = [];
    try {
      const [result] = await this.col().aggregate(reportPipeline(from, to, alerts.map(alert => alert.ip)), {
        maxTimeMS: READ_TIMEOUT_MS, allowDiskUse: true,
      }).toArray();
      totals = result?.totals?.[0] ?? {};
      sources = result?.sources ?? [];
    } catch { reasons.push('read_unavailable'); }
    if (totals.legacy) reasons.push('legacy');
    if (totals.partial) reasons.push('bounded_addresses');
    if (totals.unverifiedProxy) reasons.push('unverified_proxy');
    const items = sources.slice(0, SOURCE_LIMIT).flatMap(source => {
      const ip = normalizedAddress(source._id);
      if (!ip) return [];
      return [{
        ...reportCounts(source, Boolean(source.legacy)), ip, total: source.total,
        credentialRefusals: source.modern ? source.credentialRefusals ?? 0 : null,
        lastFailureAt: source.lastFailureAt ?? null, recentLoginFail: recent.get(ip)?.count ?? 0,
      }];
    });
    const sourcesTruncated = sources.length > SOURCE_LIMIT || alerts.length > SOURCE_LIMIT;
    return {
      days, items, from: new Date(from), to: new Date(to), updatedAt: new Date(at),
      collectionStartedAt: totals.collectionStartedAt ?? null, recentStartedAt: tracker.startedAt,
      totals: {
        ...reportCounts(totals),
        ...(reasons.includes('read_unavailable') ? Object.fromEntries(fields.map(key => [key, null])) : {}),
        loginFail: totals.modern ? totals.loginFail ?? 0 : null,
      },
      coverage: { partial: reasons.length > 0 || sourcesTruncated, reasons, sourcesTruncated },
      threshold: SECURITY_ALERT, alerts: alerts.slice(0, SOURCE_LIMIT), overallLoginAlert,
    };
  }

  /** GET /health/visits — последний вход по пользователям и число действий (записи в auditlogs) за период. */
  async visits(days: number) {
    const since = new Date(Date.now() - days * 86400_000);
    const db = this.connection.db!;
    const [users, acts] = await Promise.all([
      db.collection('users').find({ lastLoginAt: { $gte: since }, deletedAt: null }, { projection: { username: 1, fullName: 1, role: 1, lastLoginAt: 1 } })
        .sort({ lastLoginAt: -1 }).limit(200).toArray(),
      db.collection('auditlogs').aggregate([
        { $match: { createdAt: { $gte: since }, userName: { $ne: null } } },
        { $group: { _id: '$userName', actions: { $sum: 1 }, lastAt: { $max: '$createdAt' }, sections: { $addToSet: '$entityType' } } },
        { $sort: { actions: -1 } }, { $limit: 100 },
      ]).toArray(),
    ]);
    return {
      days,
      logins: users.map((u) => ({ username: u.username, name: u.fullName ?? null, role: u.role ?? null, lastLoginAt: u.lastLoginAt })),
      activity: acts.map((a) => ({ user: a._id, actions: a.actions, lastAt: a.lastAt, sections: (a.sections as string[]).slice(0, 10) })),
    };
  }
}

@Injectable()
export class SecurityMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: () => void) {
    const route = securityRoute(req.method, req.originalUrl || req.url);
    if (route.api) res.once('finish', () => {
      // Штатный nginx подменяет X-Forwarded-For одним адресом. Express заполняет
      // ips только при включённом trust proxy. Списки из нескольких узлов не используем.
      const forwarded = req.ips?.length === 1 ? req.ip : undefined;
      const usesForwarding = process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for'] !== undefined;
      const { ip, unverifiedProxy } = securityAddress(req.socket.remoteAddress, forwarded, usesForwarding, process.env.SECURITY_TRUSTED_PROXY_IPS);
      tracker.record(ip, res.statusCode, route.kind, Boolean(req.headers.authorization), Date.now(), unverifiedProxy);
    });
    next();
  }
}
