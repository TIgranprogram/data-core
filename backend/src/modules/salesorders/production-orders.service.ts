import { claimWritableOrders, withOrderWrite } from '../../common/order-archive/write';
import { BadRequestException, Logger, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import { DataVersionService } from '../../common/data-version/data-version.service';
import { parseList } from '../../common/list-query';
import { ACTIVE_STAGES, DONE_STAGES, ORDER_STAGES, STAGE_LABELS, type OrderStage } from '../../common/text/order-key';
import { numberLines, sortLines, sortOrdersByEntry } from '../../common/text/production-seq';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { loadOrderMatches } from '../matching/match-facts';
import { blockText, isMatched } from '../matching/matching-rules';
import { ourCompanies } from '../../common/our-companies';
import { loadOrderDesignTasks, loadReadinessFacts, readinessChecks, readinessWarnings, suppressedOrderDesign, type Readiness } from './order-readiness';
import { checkAssign, compareProductionNo, groupKey, summarize, toProduce, type ProduceLine } from './production-orders';
import { SalesOrder, SalesOrderDocument } from './sales-order.schema';
import { SalesOrdersService, nextProductionNo, UNASSIGNED } from './salesorders.service';
import { promises as fs } from 'fs';
import sharp from 'sharp';
import { safeUploadPath } from '../../common/uploads/safe-path';
import { renderOrderPdf, ruDate, ruNum } from './order-pdf';
import { orderWorkStates } from './order-work-states';
import { orderDesignStates } from './order-design-states';
import { orderPositionThumbs } from './order-position-thumbs';

type Doc = Record<string, unknown>;
type See = { requests?: boolean; stock?: boolean; design?: boolean; work?: boolean };
const SORT = ['productionNo', 'deadline', 'customer', 'createdAt'];
const FIELDS = { activeArchiveVersion: 1, cancelledAt: 1, 'legal.state':1, orderNo: 1, customer: 1, companyId: 1, stage: 1, priority: 1, productionNo: 1, productionAddedAt: 1, createdAt: 1, shipDate: 1, productionDeadline: 1, deliveryDeadline: 1 };
const ts = (d: unknown) => (d ? new Date(d as Date).getTime() : Infinity);
const orderLineKey = (orderId: unknown, incomeId: unknown) => `${String(orderId)}/${String(incomeId)}`;

/** Для юридических источников действует та же видимость примечаний, что и в карточке. */
function printableNote(row: Doc, seeMoney: boolean) {
  if (!seeMoney && (row.legal || row.legalSummary || row.sourceLine || row.sourceRowKey)) return undefined;
  return row.notes;
}

/** Печать показывает задачу только для её договора и позиции. */
function designTasksForPrint(tasks: Doc[], lines: Doc[], products: Doc[]) {
  const printed = new Set(lines.map(line => orderLineKey(line.orderId, line._id)));
  const byIncome = new Map<string, Doc | null>();
  for (const line of lines) {
    const id = String(line._id);
    byIncome.set(id, byIncome.has(id) ? null : line);
  }
  const taskCount = new Map<string, number>();
  for (const task of tasks) {
    const id = String(task.incomeId);
    taskCount.set(id, (taskCount.get(id) ?? 0) + 1);
  }

  const suppressed = suppressedOrderDesign(lines, products);
  const result = new Map<string, Doc>();
  for (const task of tasks) {
    if (task.status === 'cancelled') continue;
    let orderId = task.orderId;
    if (orderId == null) {
      const id = String(task.incomeId), line = byIncome.get(id);
      // У старой записи допустима единственная связь, подтверждённая состоянием строки на момент создания задачи.
      if (taskCount.get(id) !== 1 || !line?.orderId || !(line.updatedAt instanceof Date)
          || !(task.createdAt instanceof Date) || !(+line.updatedAt < +task.createdAt)) continue;
      orderId = line.orderId;
    }
    const key = orderLineKey(orderId, task.incomeId);
    if (printed.has(key) && !suppressed({ ...task, orderId })) result.set(key, task);
  }
  return result;
}

/**
 * Заказ производства = договоры (`salesorders`) с одним `productionNo`; без № — каждый договор сам по себе.
 * Список, карточка с группами по договорам, сквозная нумерация, «К производству», этап «ко всем договорам».
 * Группировка — в памяти (договоров сотни): так фильтры, счётчики и сортировка считаются по объединённому заказу.
 */
@Injectable()
export class ProductionOrdersService {
  private readonly log = new Logger(ProductionOrdersService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SalesOrder.name) private readonly model: Model<SalesOrderDocument>,
    private readonly orders: SalesOrdersService,
    private readonly audit: AuditService,
    private readonly notices: NotificationsService,
    @Optional() private readonly versions?: DataVersionService,
  ) {}

  private async byNo(no: string) {
    return await this.model.find({ productionNo: no, deletedAt: null }).lean().exec() as Doc[];
  }

  /** Все действующие договоры заказа по ключу (№ заказа или id договора без №), по порядку входа. */
  private async members(key: string): Promise<Doc[]> {
    const k = String(key).trim();
    let docs: Doc[] = [];
    if (/^[0-9a-f]{24}$/i.test(k)) {
      const one = await this.model.findOne({ _id: new Types.ObjectId(k), deletedAt: null }).lean().exec() as Doc | null;
      if (one) docs = one.productionNo ? await this.byNo(String(one.productionNo)) : [one];
    }
    if (!docs.length) docs = await this.byNo(k);
    if (!docs.length) throw new NotFoundException('Заказ не найден');
    return sortOrdersByEntry(docs);
  }

  /** Договоры без № заказа: id, № договора, заказчик, дата, сумма, число позиций. */
  /** Группировка новых источников — организация работы, не запуск производства. */
  private async groupingOnlyIds(docs:Doc[]){
    const ids=docs.filter(d=>!d.legal).map(d=>d._id);
    const manual=ids.length?await this.connection.db!.collection('incomes').find({orderId:{$in:ids},matchingMode:'manual',deletedAt:null,cancelledAt:null},{projection:{orderId:1,matchingMode:1}}).sort({_id:1}).toArray():[];
    return new Set([...docs.filter(d=>!!d.legal).map(d=>String(d._id)),...manual.filter(d=>d.matchingMode==='manual').map(d=>String(d.orderId))]);
  }

  async unassigned(q: Record<string, unknown> = {}) {
    const p = parseList(q, { sortable: ['createdAt'], defaultSort: '-createdAt', defaultLimit: 25 });
    const { filter } = this.orders.filters({ search: q.q ?? q.search });
    const full = { $and: [filter, { $or: [{ productionNo: null }, { productionNo: '' }, { productionNo: { $exists: false } }] }] };
    const [docs, total] = await Promise.all([
      this.model.find(full, { 'legal.state':1,orderNo: 1, customer: 1, contractDate: 1, createdAt: 1 }).sort({ createdAt: -1, _id: -1 }).skip(p.skip).limit(p.limit).lean().exec() as Promise<Doc[]>,
      this.model.countDocuments(full).exec(),
    ]);
    const ids = docs.map((d) => d._id);
    const agg = ids.length ? await this.connection.db!.collection('incomes').aggregate([
      { $match: { orderId: { $in: ids }, deletedAt: null, cancelledAt: null } },
      { $group: { _id: '$orderId', lines: { $sum: 1 }, amount: { $sum: '$amount' } } },
    ]).toArray() : [];
    const facts = await loadOrderMatches(this.connection.db!, ids);
    const groupingOnly=await this.groupingOnlyIds(docs);
    const sum = new Map(agg.map((a) => [String(a._id), a]));
    const items = docs.map((d) => ({
      id: String(d._id), orderNo: (d.orderNo as string | undefined) ?? '', customer: (d.customer as string | undefined) ?? '',
      date: (d.contractDate ?? d.createdAt) as Date, amount: sum.get(String(d._id))?.amount ?? 0, lineCount: sum.get(String(d._id))?.lines ?? 0,
      matchedCount: facts.get(String(d._id))?.matched ?? 0, canAssign: groupingOnly.has(String(d._id))||((facts.get(String(d._id))?.total ?? 0) > 0 && facts.get(String(d._id))?.unmatched.length === 0),
    }));
    // поиск ничего не дал среди свободных — подсказать, в каком заказе договор уже стоит (окно «Добавить договоры», 16.11: «не видит договор 39»)
    const asked = String(q.q ?? q.search ?? '').trim();
    const elsewhere = !total && asked
      ? (await this.model.find({ $and: [filter, { productionNo: { $nin: [null, ''] } }] }, { orderNo: 1, customer: 1, productionNo: 1 }).sort({ createdAt: -1, _id: -1 }).limit(5).lean().exec() as Doc[])
        .map((d) => ({ id: String(d._id), orderNo: (d.orderNo as string | undefined) ?? '', customer: (d.customer as string | undefined) ?? '', productionNo: String(d.productionNo) }))
      : [];
    return { items, total, page: p.page, limit: p.limit, ...(elsewhere.length ? { elsewhere } : {}) };
  }

  /** Привязка договоров к заказу: без `productionNo` — новый (следующий № года), с ним — к существующему. Позиции нумеруются сами (по productionAddedAt). */
  async assign(contractIds: string[], productionNo?: string) {
    const ids = [...new Set(contractIds)];
    if (!ids.length) throw new BadRequestException('Выберите хотя бы один договор');
    const found = await this.model.find({ _id: { $in: ids.map((i) => new Types.ObjectId(i)) }, deletedAt: null }).lean().exec() as Doc[];
    const { missing, taken } = checkAssign(ids, found);
    if (missing.length) throw new NotFoundException(`Договор не найден: ${missing.join(', ')}`);
    if (taken.length) throw new ConflictException(`Договор уже в заказе ${taken.map((t) => t.productionNo).join(', ')}`);
    // КМ4: в заказ — только когда все позиции сопоставлены (изделие подтверждено или «не изделие»)
    const facts = await loadOrderMatches(this.connection.db!, found.map((d) => d._id));
    const groupingOnly=await this.groupingOnlyIds(found);
    const blocked = found.filter((d) => { const m = facts.get(String(d._id))!; return !groupingOnly.has(String(d._id))&&(!m.total || m.unmatched.length); });
    if (blocked.length) {
      const unmatched = blocked.map((d) => ({ orderId: String(d._id), orderNo: (d.orderNo as string | undefined) ?? '', total: facts.get(String(d._id))!.total, unmatched: facts.get(String(d._id))!.unmatched.length, lines: facts.get(String(d._id))!.unmatched.slice(0, 5) }));
      const text = blocked.map((d) => blockText((d.orderNo as string | undefined) ?? '', facts.get(String(d._id))!)).join('. ');
      throw new BadRequestException({ statusCode: 400, message: `${text}. Есть позиции без подтверждённого изделия — сопоставьте их в разделе Заказы → Без заказа → Сопоставление`, error: 'Bad Request', unmatched });
    }
    let no = String(productionNo ?? '').trim();
    if (no) {
      if (!(await this.byNo(no)).length) throw new NotFoundException(`Заказ ${no} не найден`);
    } else {
      const yy = String(new Date().getFullYear() % 100).padStart(2, '0');
      const all = await this.model.find({ productionNo: new RegExp(`^\\d+-${yy}$`) }, { productionNo: 1 }).setOptions({ includeSoftDeleted: true }).lean().exec() as Doc[];
      no = nextProductionNo(all.map((d) => d.productionNo as string), yy);
    }
    const now = new Date();
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await claimWritableOrders(this.connection.db!, session, ids);
        // повторная проверка внутри транзакции: параллельная привязка того же договора → 409
        await this.orders.assignProduction(found, no, now, session);
      });
    } finally { await session.endSession(); }
    for (const d of found) await this.audit.log({ action: 'salesorder.updated', entityType: 'SalesOrder', entityId: String(d._id), details: { partial: true, before: { productionNo: null }, after: { productionNo: no }, meta: { via: 'production-orders.assign' } } as never });
    return { productionNo: no, orderIds: ids };
  }

  /**
   * Перенос договора из одного заказа производства в другой (этап 3). Нельзя, если по договору уже есть выдачи со склада или отгрузки
   * (`ensureDetachable`). Позиции и связи едут вместе с договором: они привязаны к самому договору, а не к № заказа.
   */
  async moveContract(fromKey: string, contractId: string, toProductionNo: string) {
    const to = String(toProductionNo ?? '').trim();
    if (!to) throw new BadRequestException('Укажите заказ, в который переносим');
    const cur = await this.model.findOne({ _id: new Types.ObjectId(contractId), deletedAt: null }).lean().exec() as Doc | null;
    if (!cur) throw new NotFoundException('Договор не найден');
    const from = String(cur.productionNo ?? '').trim();
    if (!from || from !== String(fromKey).trim()) throw new ConflictException(`Договор не входит в заказ ${fromKey}`);
    if (from === to) throw new ConflictException('Договор уже в этом заказе');
    if (!(await this.byNo(to)).length) throw new NotFoundException(`Заказ ${to} не найден`);
    await withOrderWrite(this.connection, [cur._id], async session => {
      await this.orders.ensureDetachable(cur._id as Types.ObjectId, session);
      await this.orders.moveProduction(cur._id, from, to, session);
    });
    await this.audit.log({ action: 'salesorder.updated', entityType: 'SalesOrder', entityId: String(cur._id), details: { partial: true, before: { productionNo: from }, after: { productionNo: to }, meta: { via: 'production-orders.move-contract' } } as never });
    return { contractId, from, productionNo: to };
  }

  async list(q: Record<string, unknown> = {}) {
    if (q.linePreviews !== undefined && q.linePreviews !== '0' && q.linePreviews !== '1') {
      throw new BadRequestException('Параметр linePreviews должен быть 0 или 1');
    }
    const p = parseList(q, { sortable: SORT, defaultSort: '-createdAt', defaultLimit: 25 });
    // группы, счётчики вкладок и порядок не зависят от страницы — считаются один раз на версию данных и фильтр
    const withPreviews = q.linePreviews === '1';
    const pure = Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'page' && k !== 'limit' && k !== 'linePreviews'));
    const build = () => this.groupsAndCounts(q, p.sort);
    const { shown, counts, fresh } = this.versions
      ? await this.versions.cached('production-orders.list', ['salesorders', 'incomes', 'products', 'designtasks', 'designorders', 'shipments'], JSON.stringify(pure), build)
      : await build();
    const n = (ss: readonly string[]) => ss.reduce((a, s) => a + (counts[s] ?? 0), 0);
    const page = shown.slice(p.skip, p.skip + p.limit);
    const created = (g: (typeof shown)[number]) => Math.min(...g.docs.map((d) => ts(d.createdAt)));

    // сводка по позициям и названия компаний — по одному запросу на страницу
    const ids = page.flatMap((g) => g.docs.map((d) => d._id as Types.ObjectId));
    const [agg, companies, previews] = await Promise.all([
      ids.length ? this.connection.db!.collection('incomes').aggregate([
        { $match: { orderId: { $in: ids }, deletedAt: null, cancelledAt: null } },
        { $group: { _id: '$orderId', lines: { $sum: 1 }, unassigned: { $sum: { $cond: [{ $or: [UNASSIGNED, { $and: [
          { $eq: ['$matchStatus', 'auto'] }, { $ne: ['$lineType', 'service'] },
        ] }] }, 1, 0] } },
          waitingDesign: { $sum: { $cond: [{ $and: [UNASSIGNED, { $eq: ['$lineType', 'new_product'] }] }, 1, 0] } }, amount: { $sum: '$amount' }, paid: { $sum: { $cond: [{ $ifNull: ['$paidDate', false] }, '$amount', { $ifNull: ['$paidAmount', 0] }] } } } },
      ]).toArray() : [],
      ourCompanies(this.connection),
      withPreviews ? orderPositionThumbs(this.connection.db!, new Map(page.map(g => [g.key, g.docs.map(d => d._id as Types.ObjectId)]))) : null,
    ]);
    const sum = new Map(agg.map((a) => [String(a._id), a]));
    const facts = await loadReadinessFacts(this.connection.db!, new Map(page.map((g) => [g.key, this.liveIds(g.docs)])));
    const cname = new Map(companies.map((c) => [String(c.id), c.name]));
    const uniq = (v: unknown[]) => [...new Set(v.filter(Boolean).map(String))];
    // отгрузки — числом (не distinct заказов), одним запросом на страницу
    const shipRows = ids.length ? await this.connection.db!.collection('shipments').aggregate([{ $match: { orderId: { $in: ids }, deletedAt: null } }, { $group: { _id: '$orderId', n: { $sum: 1 } } }]).toArray() : [];
    const ships = new Map(shipRows.map((r) => [String(r._id), r.n as number]));
    const items = page.map((g) => {
      const actionable = g.docs.filter(d => !d.activeArchiveVersion && ['new', 'production'].includes(String(d.stage || 'new')));
      const choices = actionable.map(d => sum.get(String(d._id)));
      const financial = g.docs.map(d => sum.get(String(d._id)));
      const part = g.docs.filter(d => d.stage !== 'cancelled').map((d) => sum.get(String(d._id)));
      return {
        key: g.key, productionNo: String(g.docs[0]?.productionNo ?? '').trim() || null,
        orderIds: g.docs.map((d) => String(d._id)), orderNos: g.docs.map((d) => (d.orderNo as string | undefined) ?? ''),
        customers: uniq(g.docs.map((d) => d.customer)), companyNames: uniq(g.docs.map((d) => (d.companyId ? cname.get(String(d.companyId)) : null))),
        lineCount: part.reduce((a, s) => a + (s?.lines ?? 0), 0), amount: financial.reduce((a, s) => a + (s?.amount ?? 0), 0), paidAmount: financial.reduce((a, s) => a + (s?.paid ?? 0), 0),
        archived: g.archived, deadline: g.deadline, stage: g.stage, stageLabel: STAGE_LABELS[g.stage], stagesDiffer: g.stagesDiffer, priority: g.priority,
        createdAt: new Date(created(g)), coverPhoto: null,
        ...(previews && { positionThumbs: previews.get(g.key) ?? [] }),
        readiness: { ready: readinessChecks(facts.get(g.key)!, g.key, String(g.docs[0]._id)).ready },
        emptyContractCount: actionable.filter(d => (d.stage || 'new') === 'new' && !sum.get(String(d._id))?.lines).length,
        waitingDesignCount: choices.reduce((a, s) => a + (s?.waitingDesign ?? 0), 0),
        unassignedCount: choices.reduce((a, s) => a + (s?.unassigned ?? 0), 0),
        counts: { design: facts.get(g.key)!.openDesign, requests: facts.get(g.key)!.openRequests, inWork: facts.get(g.key)!.openWork, reservations: facts.get(g.key)!.activeReservations, shipments: g.docs.reduce((a, d) => a + (ships.get(String(d._id)) ?? 0), 0) },
      };
    });
    return { items, total: shown.length, page: p.page, limit: p.limit, counts: { all: n(ORDER_STAGES), active: n(ACTIVE_STAGES), done: n(DONE_STAGES), ...counts, fresh } };
  }

  /** Заказы (группы договоров) под фильтр, уже отсортированные + счётчики вкладок и «Новые». Результат общий — не менять. */
  private async groupsAndCounts(q: Record<string, unknown>, sort: Record<string, 1 | -1>) {
    // filter=new — «Новые»: этап «Новый», нет задач проектирования (живых) и отгрузок (пользователь 2026-10-28)
    const wantNew = q.filter === 'new';
    const { filter, stages } = this.orders.filters(wantNew ? { ...q, filter: undefined } : q);
    await this.orders.byProduct(filter, q.productId);
    // 1) договоры, подходящие под поиск/компанию/даты; 2) весь заказ целиком по их №
    const hits = await this.model.find(filter, { productionNo: 1 }).lean().exec() as Doc[];
    const nos = [...new Set(hits.map((h) => String(h.productionNo ?? '').trim()).filter(Boolean))];
    const singles = hits.filter((h) => !String(h.productionNo ?? '').trim()).map((h) => h._id);
    const or = [...(nos.length ? [{ productionNo: { $in: nos } }] : []), ...(singles.length ? [{ _id: { $in: singles } }] : [])];
    const docs = or.length ? await this.model.find({ deletedAt: null, $or: or }, FIELDS).lean().exec() as Doc[] : [];
    const byKey = new Map<string, Doc[]>();
    for (const d of docs) byKey.set(groupKey(d), [...(byKey.get(groupKey(d)) ?? []), d]);
    const groups = [...byKey.entries()].map(([key, ds]) => ({ key, docs: sortOrdersByEntry(ds), ...summarize(ds) }));

    // счётчики вкладок — по объединённым заказам, до отбора по этапу
    const counts: Record<string, number> = Object.fromEntries(ORDER_STAGES.map((s) => [s, 0]));
    for (const g of groups) counts[g.stage]++;
    const newGroups = groups.filter(g => g.docs.every(d => (d.stage || 'new') === 'new'));
    const newIds = newGroups.flatMap(g => g.docs.map(d => d._id));
    const db = this.connection.db!, inIds = { orderId: { $in: newIds }, deletedAt: null };
    const [dt, dm, sh] = newIds.length ? await Promise.all([
      loadOrderDesignTasks(db, inIds),
      db.collection('designorders').distinct('orderId', inIds), // заказ добавлен на доску проектирования
      db.collection('shipments').distinct('orderId', inIds),
    ]) : [[], [], []];
    const started = new Set([...dt.map(task => task.orderId), ...dm, ...sh].map(String));
    const freshGroups = newGroups.filter(g => g.docs.every(d => !started.has(String(d._id))));
    const fresh = freshGroups.length;
    let shown = wantNew ? freshGroups : stages ? groups.filter((g) => stages.includes(g.stage)) : groups;
    // overdue=1 — срок заказа прошёл, а этап не «отгружен»/«закрыт»/«отменён» (как isLate в pwa)
    if (q.overdue === '1' || q.overdue === 'true') {
      const today = new Date().toISOString().slice(0, 10);
      shown = shown.filter((g) => !!g.deadline && !['shipped', 'closed', 'cancelled'].includes(g.stage) && new Date(g.deadline as Date).toISOString().slice(0, 10) < today);
    }

    const field = Object.keys(sort)[0], dir = sort[field];
    const cmp = (x: number, y: number) => (x === y ? 0 : x < y ? -1 : 1) * dir;
    const created = (g: (typeof groups)[number]) => Math.min(...g.docs.map((d) => ts(d.createdAt)));
    shown.sort((a, b) => {
      const r = field === 'productionNo' ? compareProductionNo(a.docs[0]?.productionNo, b.docs[0]?.productionNo, dir)
        : field === 'deadline' ? cmp(ts(a.deadline), ts(b.deadline))
        : field === 'customer' ? String(a.docs[0]?.customer ?? '').localeCompare(String(b.docs[0]?.customer ?? ''), 'ru') * dir
        : cmp(created(a), created(b)) || compareProductionNo(a.docs[0]?.productionNo, b.docs[0]?.productionNo, dir); // импорт: одна дата — свежий «номер-год» выше
      return r || b.key.localeCompare(a.key);
    });
    return { shown, counts, fresh };
  }

  /** Карточка заказа: договоры (как `salesorders/:id`, позиции со сквозным seqNo), «К производству», срок, этап. */
  async get(key: string, see: See = {}) {
    const docs = await this.members(key);
    const cards = await Promise.all(docs.map((d) => this.orders.get(String(d._id), see)));
    const seq = numberLines(docs as never, (oid) => (cards.find((c) => c.id === oid)?.lines ?? []) as never);
    const [states, work] = await Promise.all([
      see.design ? orderDesignStates(this.connection.db!, cards) : null,
      see.work ? orderWorkStates(this.connection.db!, cards) : null,
    ]);
    const lines: ProduceLine[] = [];
    const orders = cards.map((c) => {
      const ls = sortLines(c.lines as never[]) as unknown as Array<Doc & { id: string }>;
      const withSeq = ls.map((l) => ({ ...l, ...states?.get(orderLineKey(c.id, l.id)), ...work?.get(orderLineKey(c.id, l.id)), seqNo: seq.get(l.id) ?? null, matched: isMatched(l) })) as Array<Doc & { id: string; seqNo: number | null }>;
      if (c.stage !== 'cancelled') {
        for (const l of withSeq) {
          if (l.cancelledAt) continue;
          const p = l.product as { name?: string; sku?: string } | null;
          lines.push({ seqNo: l.seqNo as number, title: String(l.title ?? ''), unit: l.unit as string | undefined, qty: l.qty as number | undefined, productId: l.productId ? String(l.productId) : null, productName: p?.name, sku: p?.sku ?? null, photo: l.photo as ProduceLine['photo'] });
        }
      }
      return { ...c, lines: withSeq, unmatchedCount: c.stage === 'cancelled' ? 0 : withSeq.filter((l) => !l.cancelledAt && !(l as unknown as { matched: boolean }).matched).length };
    });
    const sum = summarize(docs);
    // C041 Э3: срок изготовления заказа — максимум по договорам (у каждого leadDays из /salesorders/:id)
    const lead = Math.max(0, ...orders.map((o) => Number((o as Doc).leadDays) || 0));
    return { key: groupKey(docs[0]), productionNo: String(docs[0].productionNo ?? '').trim() || null, orders, unmatchedCount: orders.reduce((a, o) => a + o.unmatchedCount, 0), toProduce: toProduce(lines), leadDays: lead || null, ...sum, stageLabel: STAGE_LABELS[sum.stage] };
  }

  /** Фото для печати: файл из /uploads → PNG до 300 px (печать 66 pt); нет файла — undefined. */
  private async printImage(url?: string | null, size = 300): Promise<Buffer | undefined> {
    const path = safeUploadPath(url ?? undefined);
    if (!path) return undefined;
    try { return await sharp(await fs.readFile(path)).resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).png().toBuffer(); } catch { return undefined; }
  }

  /**
   * Производственный лист заказа (А4, без цен): шапка компании с логотипом, сроки, приоритет, сводка процессов;
   * по позициям — фото, количество, артикул/цвет/размер, маршрут изготовления с текущим шагом («В работе»),
   * проектирование (статус, исполнитель), примечание. Отменённые договоры и позиции не печатаются.
   */
  async pdf(key: string, seeMoney = false) {
    const card = await this.get(key, {});
    const live = (card.orders as Doc[]).filter((o) => o.stage !== 'cancelled');
    if (!live.length) throw new BadRequestException('В заказе нет действующих договоров — печатать нечего');
    const db = this.connection.db!;
    const linesOf = (o: Doc) => ((o.lines as Doc[]) || []).filter((l) => !l.cancelledAt && l.status !== 'cancelled');
    const all = live.flatMap(linesOf);
    const ids = all.map((l) => new Types.ObjectId(String(l.id ?? l._id)));
    const productIds = [...new Set(all.map((l) => String(l.productId ?? '')).filter((x) => Types.ObjectId.isValid(x)))].map((x) => new Types.ObjectId(x));
    const companyId = live.find((o) => o.companyId)?.companyId;
    const [org, works, designTasks, products] = await Promise.all([
      companyId && Types.ObjectId.isValid(String(companyId)) ? db.collection('organizations').findOne({ _id: new Types.ObjectId(String(companyId)) }, { projection: { name: 1, fullName: 1, shortName: 1, inn: 1, legalAddress: 1, phone: 1, assets: 1 } }) : null,
      db.collection('worktasks').find({ incomeId: { $in: ids }, deletedAt: null, status: { $ne: 'cancelled' } }, { projection: { incomeId: 1, status: 1, route: 1, stepIndex: 1, assigneeId: 1, moduleWork: 1 } }).toArray(),
      db.collection('designtasks').find({ incomeId: { $in: ids }, deletedAt: null }, { projection: { orderId: 1, incomeId: 1, status: 1, assigneeId: 1, completedAt: 1, createdAt: 1, deletedAt: 1 } }).toArray(),
      productIds.length ? db.collection('products').find({ _id: { $in: productIds } }, { projection: { workTypes: 1, kind: 1, deletedAt: 1 } }).toArray() : [],
    ]);
    const designOf = designTasksForPrint(designTasks, live.flatMap(order => linesOf(order).map(line => ({ ...line, _id: line.id ?? line._id, orderId: order.id }))), products);
    // маршрут изделия (ещё не запущено): названия видов работ из справочника
    const wtIds = products.flatMap((p) => ((p.workTypes as Array<{ workTypeId: Types.ObjectId }> | undefined) ?? []).map((w) => w.workTypeId)).filter(Boolean);
    const personIds = [...works, ...designOf.values()].map((t) => t.assigneeId).filter(Boolean) as Types.ObjectId[];
    const [wts, persons] = await Promise.all([
      wtIds.length ? db.collection('worktypes').find({ _id: { $in: wtIds } }, { projection: { name: 1 } }).toArray() : [],
      personIds.length ? db.collection('persons').find({ _id: { $in: personIds } }, { projection: { lastName: 1, firstName: 1 } }).toArray() : [],
    ]);
    const wtName = new Map(wts.map((w) => [String(w._id), String(w.name ?? '')]));
    const plan = new Map(products.map((p) => [String(p._id), ((p.workTypes as Array<{ workTypeId: Types.ObjectId }> | undefined) ?? []).map((w) => wtName.get(String(w.workTypeId))).filter(Boolean) as string[]]));
    const who = new Map(persons.map((p) => [String(p._id), [p.lastName, p.firstName].filter(Boolean).join(' ')]));
    const workOf = new Map(works.filter((w) => !w.moduleWork).map((w) => [String(w.incomeId), w]));
    const modulesOf = new Map<string, number>();
    for (const w of works.filter((work) => work.moduleWork)) {
      const id = String(w.incomeId);
      modulesOf.set(id, (modulesOf.get(id) ?? 0) + 1);
    }
    const DESIGN: Record<string, string> = { queue: 'в очереди', work: 'в работе', paused: 'на паузе', done: 'готово' };
    const logoUrl = ((org?.assets as Array<{ role: string; storageUrl: string }> | undefined) || []).find((a) => a.role === 'logo')?.storageUrl;
    const [logo, photos] = await Promise.all([this.printImage(logoUrl, 400), Promise.all(all.map((l) => this.printImage((l.photo as { url?: string } | null)?.url)))]);
    const photoOf = new Map(all.map((l, k) => [String(l.id ?? l._id), photos[k]]));
    let inWork = 0, ready = 0, inDesign = 0, pieces = 0;
    const customers = [...new Set(live.map((o) => String(o.customer ?? '').trim()).filter(Boolean))];
    const minDate = (k: string) => live.map((o) => o[k]).filter(Boolean).sort((a, b) => new Date(a as Date).getTime() - new Date(b as Date).getTime())[0] as Date | undefined;
    const contracts = live.map((o) => ({
      orderNo: String(o.orderNo ?? ''), contractDate: (o.contractDate as Date | undefined) ?? null, customer: customers.length > 1 ? String(o.customer ?? '') : undefined,
      title: o.title as string | undefined, stageLabel: STAGE_LABELS[o.stage as OrderStage],
      lines: linesOf(o).map((l) => {
        const id = String(l.id ?? l._id);
        pieces += Number(l.qty) || 0;
        const w = workOf.get(id), t = designOf.get(orderLineKey(o.id, id));
        const steps = ((w?.route as Array<{ name: string }> | undefined) ?? []).map((s) => s.name);
        const at = w ? (w.status === 'done' ? steps.length : Number(w.stepIndex ?? -1)) : -1;
        let route = (w ? steps : plan.get(String(l.productId ?? '')) ?? []).map((name, k) => ({ name, state: (w && (w.status === 'done' || k < at) ? 'done' : w && k === at && w.status === 'work' ? 'now' : 'next') as 'done' | 'now' | 'next' }));
        if (w?.status === 'done') ready++; else if (w || modulesOf.has(id)) inWork++;
        if (t && t.status !== 'done') inDesign++;
        const workText = w ? (w.status === 'done' ? 'изготовлено' : w.status === 'waiting' ? 'ждёт запуска' : '') + (w.assigneeId ? ` · ${who.get(String(w.assigneeId)) ?? ''}` : '')
          : route.length ? 'ещё не запущено в работу' : modulesOf.has(id) ? 'В работу переданы модули. Изделие ещё не завершено.' : 'маршрут не задан — запуск одной работой «Изготовление»';
        if (!w && route.length) route = route.map((s) => ({ ...s, state: 'next' as const }));
        const sku = (l.product as { sku?: string } | null)?.sku;
        const note = printableNote(l, seeMoney);
        return {
          seqNo: (l.seqNo as number | null | undefined) ?? (l.lineNo as number | undefined) ?? null, title: String(l.title ?? ''), qty: l.qty as number | undefined, unit: l.unit as string | undefined,
          facts: [sku ? `арт. ${sku}` : '', l.kind ? String(l.kind) : '', l.color ? `цвет: ${l.color}` : '', l.size ? `размер: ${l.size}` : '', l.shipDate ? `отгрузка ${ruDate(l.shipDate as Date)}` : ''].filter(Boolean),
          photo: photoOf.get(id), route, workText: route.length && w && workText ? `Изготовление: ${workText.replace(/^ · /, '')}` : route.length ? undefined : workText,
          designText: t ? `Проектирование: ${DESIGN[String(t.status)] ?? String(t.status)}${t.assigneeId ? ` · ${who.get(String(t.assigneeId)) ?? ''}` : ''}${t.status === 'done' && t.completedAt ? ` (${ruDate(t.completedAt as Date)})` : ''}` : undefined,
          note: note ? `Примечание: ${String(note)}` : undefined,
        };
      }),
    }));
    const total = all.length;
    const PRIORITY: Record<string, string> = { urgent: 'срочно', high: 'высокий', low: 'низкий' };
    const productionNo = String(card.productionNo ?? '').trim();
    const documentKind = productionNo ? 'order' : 'contract';
    const number = productionNo || String(live[0].orderNo || '—');
    const buf = await renderOrderPdf({
      documentKind, number, stageLabel: card.stageLabel as string | undefined, customer: customers.join(', '), priority: PRIORITY[String(card.priority)] ?? undefined,
      productionDeadline: minDate('productionDeadline') ?? null, shipDate: minDate('shipDate') ?? null,
      notes: live.map((o) => String(printableNote(o, seeMoney) ?? '').trim()).filter(Boolean).join(' · ') || undefined,
      summary: `Позиций ${total} · изделий ${ruNum(pieces)} шт · в проектировании ${inDesign} · в работе ${inWork} · изготовлено ${ready}`,
      org: org ? { name: String(org.fullName || org.name || org.shortName || ''), inn: org.inn as string | undefined, address: org.legalAddress as string | undefined, phone: org.phone as string | undefined } : { name: '' },
      logo, contracts,
    });
    return { buf, filename: `${documentKind === 'contract' ? 'Договор' : 'Заказ'}_${number.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.pdf` };
  }

  private liveIds(docs: Doc[]) { return docs.filter((d) => d.stage !== 'cancelled').map((d) => d._id as Types.ObjectId); }

  private async evaluate(docs: Doc[], key: string): Promise<Readiness> {
    const live = docs.filter((d) => d.stage !== 'cancelled');
    const facts = await loadReadinessFacts(this.connection.db!, new Map([[key, this.liveIds(docs)]]));
    return readinessChecks(facts.get(key)!, key, String((live[0] ?? docs[0])._id));
  }

  /** Готовность заказа к отгрузке: пункты с подсказкой «что осталось». Только подсказка — этап ставит человек. */
  async readiness(key: string): Promise<Readiness> {
    const docs = await this.members(key);
    return this.evaluate(docs, groupKey(docs[0]));
  }

  /**
   * Пересчёт после события (задача проектирования, заявка): первый переход в «готово» → уведомление менеджерам
   * (без повторов: последнее состояние — в orderreadystate, данные только data-core). Ошибки не пробрасываются.
   */
  async recheck(orderId: unknown, actorId?: string): Promise<void> {
    try {
      if (!orderId || !Types.ObjectId.isValid(String(orderId))) return;
      const docs = await this.members(String(orderId));
      const key = groupKey(docs[0]);
      const r = await this.evaluate(docs, key);
      const state = this.connection.db!.collection<{ _id: string; ready: boolean }>('orderreadystate');
      const prev = await state.findOneAndUpdate({ _id: key }, { $set: { ready: r.ready, at: new Date() } }, { upsert: true, returnDocument: 'before' });
      const stage = summarize(docs).stage;
      if (r.ready && !prev?.ready && ORDER_STAGES.indexOf(stage) < ORDER_STAGES.indexOf('ready')) {
        const no = String(docs[0].productionNo ?? '').trim() || String(docs[0].orderNo ?? '');
        await this.notices.toRoles(['manager'], { type: 'order_ready', text: `Заказ ${no || 'без номера'} прошёл все проверки — можно отметить «Готов к отгрузке»`, href: `#salesorders?open=${encodeURIComponent(key)}` }, actorId);
      }
    } catch (e) {
      this.log.warn(`Пересчёт готовности заказа не удался: ${(e as Error).message}`);
    }
  }

  /** Этап «ко всем договорам»: подтягивает отстающие договоры до `stage` (опережающие и отменённые не трогает), пишет историю каждого. */
  async setStage(key: string, stage: string, see: See = {}, requireDistribution = false, expected?: string[], selected?: string[]) {
    if (!(ORDER_STAGES as readonly string[]).includes(stage)) throw new BadRequestException(`Неизвестный этап «${stage}»`);
    if (stage === 'cancelled') throw new BadRequestException('Отменить можно только договор — откройте его и отмените там');
    const docs = await this.members(key);
    const target = ORDER_STAGES.indexOf(stage as OrderStage);
    const changed = () => new ConflictException('Состав или этап заказа изменился. Откройте заказ заново.');
    if (expected && (expected.length !== docs.length || docs.some(d => !expected.includes(String(d._id))))) throw changed();
    const todo = docs.filter(d => d.stage !== 'cancelled' && ORDER_STAGES.indexOf((d.stage as OrderStage) || 'new') < target
      && (!selected || selected.includes(String(d._id))));
    if (selected && (!selected.length || selected.length !== todo.length)) throw changed();
    await this.orders.assertHasLines(todo as never, stage);
    if (todo.length) await withOrderWrite(this.connection, todo.map(d => d._id), async session => {
      // Переводим только выбранные договоры и сверяем принадлежность после захвата.
      if (expected || selected) {
        const current = await this.connection.db!.collection('salesorders').find(
          { _id: { $in: todo.map(d => d._id as Types.ObjectId) }, deletedAt: null },
          { session, projection: { productionNo: 1, stage: 1 } },
        ).toArray();
        if (current.length !== todo.length || current.some(d => groupKey(d) !== groupKey(docs[0]))) throw changed();
      }
      if (requireDistribution && stage === 'production') await this.orders.assertDistributed(todo.map(d => d._id as Types.ObjectId), session);
      for (const d of todo) {
        await this.orders.advanceStage(d._id, d.stage ?? null, stage, session);
      }
    });
    for (const d of todo) {
      await this.audit.log({ action: 'salesorder.updated', entityType: 'SalesOrder', entityId: String(d._id), details: { partial: true, before: { stage: d.stage }, after: { stage }, meta: { via: 'production-orders', key } } as never });
    }
    // «Готов к отгрузке» — решение человека: не всё готово — разрешаем, но предупреждаем
    const warnings = stage === 'ready' ? readinessWarnings(await this.evaluate(docs, groupKey(docs[0]))) : [];
    return { ...(await this.get(key, see)), changed: todo.map((d) => String(d._id)), warnings };
  }
}
