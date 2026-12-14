import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

export const SECURITY_TTL_DAYS = 30;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const MAX_COMMON_ADDRESSES = 2_000;
const MAX_LOGIN_ADDRESSES = 1_000;
export const SECURITY_ALERT = { windowMinutes: 10, attempts: 5 };

export const securityCounters = () => ({
  requests: 0, c401: 0, c403: 0, c404: 0, c429: 0, loginFail: 0, loginLimited: 0,
  c401Refresh: 0, c401Health: 0, c401Other: 0, c401Authorized: 0,
});
type Counters = ReturnType<typeof securityCounters>;
interface Source {
  counters: Counters;
  lastFailureAt: Date | null;
  requestsKnown: boolean;
}
interface Day {
  totals: Counters;
  common: Map<string, Source>;
  login: Map<string, Source>;
  partial: boolean;
  unverifiedProxy: boolean;
  dirty: boolean;
  collectedAt: Date;
}
interface Sample {
  day: string;
  collectedAt: Date;
  counters: Counters;
  ip?: string;
  lastFailureAt?: Date | null;
  requestsKnown?: boolean;
  partial?: boolean;
  unverifiedProxy?: boolean;
}

export const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
export const midnight = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;
export const dayMs = DAY_MS;

export function normalizedAddress(value?: string) {
  if (!value || value.includes('%')) return null;
  const canonical = value.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  const family = isIP(canonical);
  if (family === 4) return canonical;
  if (family !== 6) return null;
  const ipv6 = new URL('http://[' + canonical + ']').hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ipv6);
  if (!mapped) return ipv6;
  return mapped.slice(1).flatMap(word => {
    const n = parseInt(word, 16);
    return [n >> 8, n & 255];
  }).join('.');
}

export function securityAddress(
  socket: string | undefined, forwarded: string | undefined, usesForwarding: boolean, trustedPeers = '',
) {
  const peer = normalizedAddress(socket);
  if (!usesForwarding) return { ip: peer, unverifiedProxy: false };
  const proxy = peer && (peer === '127.0.0.1' || peer === '::1' ||
    trustedPeers.split(',').some(value => normalizedAddress(value.trim()) === peer));
  const ip = proxy ? normalizedAddress(forwarded) : null;
  return { ip, unverifiedProxy: !ip };
}

export type SecurityKind = 'login' | 'refresh' | 'health' | 'other';

export function securityRoute(method: string | undefined, url: string): { api: boolean; kind: SecurityKind } {
  const path = url.split('?', 1)[0].toLowerCase();
  return {
    api: path === '/api' || path.startsWith('/api/'),
    kind: method === 'POST' && /^\/api\/auth\/login\/?$/.test(path) ? 'login'
      : method === 'POST' && /^\/api\/auth\/refresh\/?$/.test(path) ? 'refresh'
      : /^\/api\/health(?:\/|$)/.test(path) ? 'health' : 'other',
  };
}

function increment(counters: Counters, status: number, kind: SecurityKind, authorized: boolean) {
  counters.requests++;
  switch (status) {
    case 401:
      counters.c401++;
      if (authorized) counters.c401Authorized++;
      if (kind === 'login') counters.loginFail++;
      else if (kind === 'refresh') counters.c401Refresh++;
      else if (kind === 'health') counters.c401Health++;
      else counters.c401Other++;
      break;
    case 403: counters.c403++; break;
    case 404: counters.c404++; break;
    case 429: counters.c429++; if (kind === 'login') counters.loginLimited++; break;
  }
}

export class SecurityTracker {
  readonly startedAt = new Date();
  private days = new Map<string, Day>();
  private recent = new Map<number, { total: number; sources: Map<string, { count: number; last: number }> }>();
  private lostUntil = 0;

  record(ip: string | null, status: number, kind: SecurityKind, authorized = false, at = Date.now(), unverifiedProxy = false) {
    const date = utcDay(at);
    const day = this.days.get(date) ?? this.startDay(date, at);
    const refused = [401, 403, 404, 429].includes(status);
    increment(day.totals, status, kind, authorized);
    day.dirty = true;
    day.unverifiedProxy ||= unverifiedProxy;
    const loginRefused = kind === 'login' && status === 401;
    const window = loginRefused ? this.recordRecentTotal(at) : null;
    if (!ip) { day.partial ||= refused && !unverifiedProxy; return; }
    let source = day.login.get(ip) ?? day.common.get(ip);
    const priority = loginRefused || (kind === 'login' && status === 429);
    if (priority && !day.login.has(ip) && day.login.size < MAX_LOGIN_ADDRESSES) {
      source ??= this.source(day.common.size < MAX_COMMON_ADDRESSES);
      day.common.delete(ip);
      day.login.set(ip, source);
    }
    if (!source && day.common.size < MAX_COMMON_ADDRESSES) {
      source = this.source(true);
      day.common.set(ip, source);
    }
    if (!source) { day.partial ||= refused; return; }
    increment(source.counters, status, kind, authorized);
    if (refused) source.lastFailureAt = new Date(at);
    if (window) this.trackRecent(window.sources, ip, at, day);
  }

  private source(requestsKnown: boolean): Source {
    return { counters: securityCounters(), lastFailureAt: null, requestsKnown };
  }

  private startDay(date: string, at: number) {
    for (const [key, day] of this.days) {
      if (key >= utcDay(at - DAY_MS)) continue;
      if (day.dirty) this.lostUntil = at + SECURITY_TTL_DAYS * DAY_MS;
      this.days.delete(key);
    }
    const day: Day = {
      totals: securityCounters(), common: new Map(), login: new Map(),
      partial: false, unverifiedProxy: false, dirty: false, collectedAt: new Date(at),
    };
    this.days.set(date, day);
    return day;
  }

  private trimRecent(at: number) {
    const minute = Math.floor(at / MINUTE_MS);
    for (const key of this.recent.keys()) {
      if (key <= minute - SECURITY_ALERT.windowMinutes) this.recent.delete(key);
    }
    return minute;
  }

  private recordRecentTotal(at: number) {
    const minute = this.trimRecent(at);
    const window = this.recent.get(minute) ?? { total: 0, sources: new Map<string, { count: number; last: number }>() };
    window.total++;
    this.recent.set(minute, window);
    return window;
  }

  private trackRecent(sources: Map<string, { count: number; last: number }>, ip: string, at: number, day: Day) {
    const current = sources.get(ip);
    if (!current && sources.size >= MAX_LOGIN_ADDRESSES) { day.partial = true; return; }
    sources.set(ip, { count: (current?.count ?? 0) + 1, last: at });
  }

  recentFailures(at: number) {
    this.trimRecent(at);
    const out = new Map<string, { count: number; last: number }>();
    for (const { sources } of this.recent.values()) {
      for (const [ip, entry] of sources) {
        const previous = out.get(ip);
        out.set(ip, { count: (previous?.count ?? 0) + entry.count, last: Math.max(previous?.last ?? 0, entry.last) });
      }
    }
    return out;
  }

  recentLoginTotal(at: number) {
    this.trimRecent(at);
    let total = 0;
    for (const window of this.recent.values()) total += window.total;
    return total;
  }

  lost(at: number) { return at < this.lostUntil; }

  drain() {
    const rows: Sample[] = [];
    for (const [day, state] of this.days) {
      if (!state.dirty) continue;
      rows.push({ day, collectedAt: state.collectedAt, counters: state.totals, partial: state.partial, unverifiedProxy: state.unverifiedProxy });
      state.totals = securityCounters();
      state.dirty = false;
      for (const [ip, source] of [...state.login, ...state.common]) {
        if (!source.lastFailureAt || !source.counters.requests) continue;
        rows.push({ day, collectedAt: state.collectedAt, ip, ...source });
        source.counters = securityCounters();
      }
    }
    return rows.length ? { id: randomUUID(), rows } : null;
  }
}
