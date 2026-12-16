import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { SupplyImportsService } from '../supply/supply-imports.service';
import { BadRequestException, ConflictException, Injectable, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { ACTIVE_STAGES } from '../../common/text/order-key';
import { canSeeMoney } from '../../common/roles-hierarchy';
import { sharedCount, sharedFind } from '../../common/shared-collections';
import { stockScopeFor, type StockScope } from '../../common/stock-scope';
import { docScopeMatch } from '../../common/supply-scope';
import { openDesignQuestionStages, type OpenDesignQuestion } from '../../common/design-question-query';
import { designTaskVisibility } from '../../common/design-task-visibility';
import { FinanceService } from '../finance/finance.service';
import { presentWork } from '../work/work-present';
import { StockService } from '../stock/stock.service';
import { ZonesService } from '../zones/zones.service';
import { isMine, pickScope, ZONE_OF } from './today-scope';
import { addDays, buildFeed, buildPulse, buildWeek, type RawItem } from './today-feed';

const iso = (d: unknown) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '');
const LIMIT = 300;
/** Заказ ещё не отгружен. */
const NOT_SHIPPED = ['new', 'production', 'ready', 'partly'];
const STAGES = ['new', 'production', 'ready', 'partly', 'shipped'];

/**
 * «Сегодня» (GET /api/today): лента дел, неделя, показатели. Только чтение.
 * Раздел, закрытый для роли (`roles.appSections`), и деньги не-денежной роли не читаются вовсе.
 * Поставка — `supplyrequests.neededBy` при status ordered; отгрузка — `salesorders.shipDate` при этапе до «отгружен»;
 * срок задачи — `designtasks.manual.deadline`, иначе срок/отгрузка заказа; вопрос — `designnotes.needsAnswer`.
 */
@Injectable()
export class TodayService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly finance: FinanceService,
    private readonly stock: StockService,
    @Optional() private readonly zones?: ZonesService,
    @Optional() private readonly imports?: SupplyImportsService,
  ) {}

  async get(user: { id?: string; role?: string; isOwner?: boolean } | undefined, q: { days?: unknown; scope?: unknown }, now = new Date()) {
    const days = q.days === undefined || q.days === '' ? 7 : Number(q.days);
    if (!Number.isInteger(days) || days < 1 || days > 31) throw new BadRequestException('Горизонт — от 1 до 31 дня');
    // дата по Москве: сервер живёт в UTC, а день менеджера начинается раньше
    const today = new Date(now.getTime() + 3 * 3600000).toISOString().slice(0, 10);
    const open = openSectionsFor(user);
    const see = (id: string) => sectionOpen(open, id);
    const money = canSeeMoney(user) && see('money');
    const db = this.connection.db!;
    const horizon = addDays(today, Math.max(days - 1, 3));
    const upto = new Date(horizon + 'T23:59:59.999Z');
    const none = Promise.resolve(null);

    const [supply, orders, design, work, questions, stock, forecast] = await Promise.all([
      see('requests') ? this.supply(db, upto, stockScopeFor(user)) : none,
      see('salesorders') ? this.orders(db, upto, today) : none,
      see('design') ? this.design(db, upto, today) : none,
      see('work') ? this.work(db, upto) : none,
      see('design') ? this.questions(db) : none,
      see('stock') ? this.stockCounts(user) : none,
      money ? this.finance.forecast({ days: 14, today }) : none,
    ]);

    const items: RawItem[] = [...(supply?.items ?? []), ...(orders?.items ?? []), ...(design?.items ?? []), ...(work?.items ?? []), ...(questions?.items ?? [])];
    const payments: RawItem[] = (forecast?.days ?? []).filter((d) => d.expense > 0).map((d) => ({
      kind: 'payment' as const, id: d.date, title: `К оплате ${Math.round(d.expense).toLocaleString('ru-RU')} ₽`, sub: '', due: d.date,
      actions: [{ id: 'open', label: 'Открыть' }],
    }));
    items.push(...payments);
    for (const it of items) it.zoneCode = ZONE_OF[it.kind];
    const zs = (await this.zones?.scopeOf(user?.id)) ?? null;
    const scope = pickScope(q.scope, zs);
    const shown = scope.mode === 'mine' && zs ? items.filter((it) => isMine(it, zs)) : items;

    const { feed, total, all } = buildFeed(shown, today);
    const metrics: Record<string, unknown> = {};
    if (supply) metrics.supply = { counts: supply.counts };
    if (orders) metrics.orders = { byStage: orders.byStage, overdue: orders.overdue };
    if (stock) metrics.stock = stock;
    if (design) metrics.design = { counts: design.counts };
    if (work) metrics.work = work.inWork;
    if (forecast) metrics.money = { days: forecast.days.map((d) => ({ date: d.date, balance: d.closing })) };
    return { today, scope, pulse: buildPulse(all), feed, feedTotal: total, week: buildWeek(shown, today, days), metrics };
  }

  /**
   * Числа на пунктах меню одним запросом (GET /api/me/counters). Те же значения, что давали списки с limit=1.
   * Ключ раздела, закрытого роли, в ответе отсутствует; «ждём оплату» — только денежным ролям.
   */
  async counters(user: Partial<AuthenticatedUser> | undefined) {
    const open = openSectionsFor(user);
    const see = (id: string) => sectionOpen(open, id);
    const db = this.connection.db!;
    const live = { deletedAt: null };
    const count = (coll: string, filter: Record<string, unknown>) => db.collection(coll).countDocuments({ ...live, ...filter });
    const out: Record<string, number> = {};
    await Promise.all([
      see('requests') && this.supplyFilter(stockScopeFor(user)).then(async (filter) => {
        const excluded = this.imports && user?.id && user.role && user.username
          ? await this.imports.orderedExclusions({ ...user, id: user.id, role: user.role, username: user.username }, stockScopeFor(user)) : [];
        out.requests = await sharedCount(db.collection('supplyrequests'), 'supplyrequests', {
          ...filter, status: { $in: ['requested', 'in_progress', 'ordered', null] },
          ...(excluded.length ? { $nor: [{ status: 'ordered', paid: { $ne: true }, invoiceId: { $in: excluded } }] } : {}),
        }) as number;
      }),
      see('stock') && this.stockCounts(user).then((c) => { if (c) out.stockLow = c.low; }),
      see('money') && canSeeMoney(user) && count('incomes', { cancelledAt: null, paidDate: null, paidAmount: { $not: { $gt: 0 } }, shipDate: { $ne: null }, amount: { $gt: 0 } }).then((n) => { out.awaiting = n; }),
      // как чип «В работе» на доске заказов: число заказов производства (группы), не договоров
      see('salesorders') && this.activeProductionCount(db).then((n) => { out.salesorders = n; }),
      see('design') && designTaskVisibility(db).then(async (visibility) => {
        out.design = await count('designtasks', { ...visibility, status: { $in: ['queue', 'work'] } });
      }),
      see('work') && count('worktasks', { status: { $in: ['waiting', 'work'] } }).then((n) => { out.work = n; }),
    ]);
    return out;
  }

  /** Заказы в активных этапах (new…partly) по самому отстающему договору группы — как GET /production-orders counts.active. */
  private async activeProductionCount(db: NonNullable<Connection['db']>) {
    const rows = await db.collection('salesorders').find(
      { deletedAt: null, stage: { $nin: ['cancelled'] } },
      { projection: { productionNo: 1, stage: 1 } },
    ).toArray();
    const rank = (s: string) => { const i = (ACTIVE_STAGES as readonly string[]).indexOf(s); return i < 0 ? 99 : i; };
    const by = new Map<string, string>();
    for (const d of rows) {
      const key = String(d.productionNo ?? '').trim() || String(d._id);
      const st = String(d.stage || 'new');
      const prev = by.get(key);
      if (prev === undefined || rank(st) < rank(prev)) by.set(key, st);
    }
    let n = 0;
    for (const st of by.values()) if ((ACTIVE_STAGES as readonly string[]).includes(st)) n++;
    return n;
  }

  private async supplyFilter(scope: StockScope | null): Promise<Record<string, unknown>> {
    const base = { deletedAt: null, maxHistory: { $ne: true } };
    return scope ? { ...base, $and: [await docScopeMatch(this.connection, scope)] } : base;
  }

  private async supply(db: NonNullable<Connection['db']>, upto: Date, scope: StockScope | null) {
    const base = await this.supplyFilter(scope);
    const [by, rows] = await Promise.all([
      db.collection('supplyrequests').aggregate<{ _id: string; n: number }>([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
      sharedFind(db.collection('supplyrequests'), 'supplyrequests', { ...base, status: 'ordered', neededBy: { $lte: upto } }, {
        projection: { num: 1, title: 1, neededBy: 1, supplierId: 1, requestedBy: 1, responsibleId: 1 },
        findOptions: { sort: { neededBy: 1 }, limit: LIMIT },
      }).toArray(),
    ]);
    const counts: Record<string, number> = { requested: 0, in_progress: 0, ordered: 0, received: 0 };
    for (const b of by) if (b._id in counts) counts[b._id] = b.n;
    const items = rows.flatMap((r) => (iso(r.neededBy) ? [{
      kind: 'delivery' as const, id: String(r._id), title: String(r.title ?? 'Заявка'), sub: r.num ? `Заявка №${r.num}` : '', due: iso(r.neededBy),
      actions: [{ id: 'receive', label: 'Принять' }, { id: 'move', label: 'Перенести дату' }],
      ...(r.responsibleId ? { personId: String(r.responsibleId) } : {}),
    }] : []));
    return { counts, items };
  }

  private async orders(db: NonNullable<Connection['db']>, upto: Date, today: string) {
    const base = { deletedAt: null };
    const [by, overdue, rows] = await Promise.all([
      db.collection('salesorders').aggregate<{ _id: string; n: number }>([{ $match: { ...base, stage: { $in: STAGES } } }, { $group: { _id: '$stage', n: { $sum: 1 } } }]).toArray(),
      db.collection('salesorders').countDocuments({ ...base, stage: { $in: NOT_SHIPPED }, shipDate: { $lt: new Date(today + 'T00:00:00Z') } }),
      db.collection('salesorders').find({ ...base, stage: { $in: NOT_SHIPPED }, shipDate: { $lte: upto } },
        { projection: { orderNo: 1, customer: 1, title: 1, shipDate: 1, responsibleId: 1 }, sort: { shipDate: 1 }, limit: LIMIT }).toArray(),
    ]);
    const byStage: Record<string, number> = Object.fromEntries(STAGES.map((s) => [s, 0]));
    for (const b of by) byStage[b._id] = b.n;
    const items = rows.flatMap((o) => (iso(o.shipDate) ? [{
      kind: 'shipment' as const, id: String(o._id), title: `Заказ ${o.orderNo ?? ''}`.trim(), sub: String(o.customer ?? o.title ?? ''), due: iso(o.shipDate),
      actions: [{ id: 'open', label: 'Открыть' }, { id: 'shipped', label: 'Отгружено' }],
      ...(o.responsibleId ? { personId: String(o.responsibleId) } : {}),
    }] : []));
    return { byStage, overdue, items };
  }

  private async design(db: NonNullable<Connection['db']>, upto: Date, today: string) {
    const base = { deletedAt: null, ...await designTaskVisibility(db) };
    const [by, doneWeek, rows] = await Promise.all([
      db.collection('designtasks').aggregate<{ _id: string; n: number }>([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
      db.collection('designtasks').countDocuments({ ...base, status: 'done', completedAt: { $gte: new Date(addDays(today, -7) + 'T00:00:00Z') } }),
      db.collection('designtasks').find({ ...base, status: { $in: ['queue', 'work'] } },
        { projection: { seq: 1, title: 1, orderId: 1, assigneeId: 1, 'manual.deadline': 1 }, limit: LIMIT }).toArray(),
    ]);
    const counts = { queue: 0, work: 0, paused: 0, done: doneWeek };
    for (const b of by) if (b._id === 'queue' || b._id === 'work' || b._id === 'paused') counts[b._id] = b.n;
    const oids = rows.filter((r) => r.orderId).map((r) => r.orderId);
    const ords = oids.length ? await db.collection('salesorders').find({ _id: { $in: oids } },
      { projection: { orderNo: 1, productionDeadline: 1, shipDate: 1 } }).toArray() : [];
    const ord = new Map(ords.map((o) => [String(o._id), o]));
    const items = rows.flatMap((r) => {
      const o = r.orderId ? ord.get(String(r.orderId)) : undefined;
      const due = iso((r.manual as { deadline?: Date } | undefined)?.deadline) || iso(o?.productionDeadline) || iso(o?.shipDate);
      if (!due || new Date(due + 'T00:00:00Z') > upto) return [];
      return [{ kind: 'design' as const, id: String(r._id), title: String(r.title || `Задача D-${r.seq}`), sub: o?.orderNo ? `Заказ ${o.orderNo}` : '', due, actions: [{ id: 'open', label: 'Открыть' }], ...(r.assigneeId ? { personId: String(r.assigneeId) } : {}) }];
    });
    return { counts, items };
  }

  /** Задания «В работе» (ждут запуска и идут) со сроком заказа: без срока в ленту не идут. Метрика — число заданий в работе. */
  private async work(db: NonNullable<Connection['db']>, upto: Date) {
    const base = { deletedAt: null };
    const [inWork, rows] = await Promise.all([
      db.collection('worktasks').countDocuments({ ...base, status: 'work' }),
      db.collection('worktasks').find({ ...base, status: { $in: ['waiting', 'work'] } }, { sort: { seq: 1 }, limit: LIMIT }).toArray(),
    ]);
    const shown = await presentWork(this.connection, rows);
    const items = shown.flatMap((w) => {
      const due = iso(w.deadline);
      if (!due || new Date(due + 'T00:00:00Z') > upto) return [];
      return [{
        kind: 'work' as const, id: w.id, title: w.currentStep ? `${w.title} · ${w.currentStep}` : w.title,
        sub: [w.customer, w.productionNo ? `заказ № ${w.productionNo}` : ''].filter(Boolean).join(' · '), due, actions: [],
        ...(w.assigneeId ? { personId: w.assigneeId } : {}),
      }];
    });
    return { inWork, items };
  }

  /** Открытые вопросы по задачам проектирования: срок — день вопроса (ждёт ответа «сегодня и дольше»). */
  private async questions(db: NonNullable<Connection['db']>) {
    const rows = await db.collection('designnotes').aggregate<OpenDesignQuestion>([
      ...openDesignQuestionStages(),
      { $sort: { createdAt: 1, _id: 1 } },
      { $limit: 50 },
      { $project: { taskId: 1, text: 1, createdAt: 1, 'task.seq': 1, 'task.title': 1, 'task.assigneeId': 1 } },
    ]).toArray();
    const items = rows.map((r) => ({
      kind: 'question' as const, id: String(r._id), taskId: String(r.taskId), title: String(r.text ?? '').slice(0, 120), sub: String(r.task.title || `Задача D-${r.task.seq}`), due: iso(r.createdAt) || '9999-12-31',
      actions: [{ id: 'answer', label: 'Ответить' }],
      ...(r.task.assigneeId ? { personId: String(r.task.assigneeId) } : {}),
    }));
    return { items };
  }

  private async stockCounts(user: { role?: string; isOwner?: boolean } | undefined) {
    try {
      const { counts } = await this.stock.listItems({ limit: 1, held: '1' }, stockScopeFor(user));
      return { ok: counts.ok, low: counts.low, none: counts.none };
    } catch (error) {
      const response = error instanceof ConflictException ? error.getResponse() : null;
      if (response && typeof response === 'object' && 'code' in response && response.code === 'STOCK_DEFAULT_REQUIRED') return null;
      throw error;
    }
  }
}
