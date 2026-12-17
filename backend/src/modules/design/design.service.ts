import { claimWritableOrders, withOrderWrite } from '../../common/order-archive/write';
import { fillProductDesigner } from '../product';
import { withDesignWrite } from './design-write';
import type { ClientSession } from 'mongoose';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import { parseSheetDate } from '../../common/date-parse';
import { escapeRe, oid, oids, parseList } from '../../common/list-query';
import { CounterService } from '../counter/counter.service';
import { ZonesService } from '../zones/zones.service';
import { NotificationsService } from '../notifications/notifications.service';
import { isUnassigned } from '../../common/line-match-state';
import { DESIGN_LINE_PROJECTION } from '../../common/design-line-policy';
import { designTaskVisibility } from '../../common/design-task-visibility';
import { ProductionOrdersService } from '../salesorders/production-orders.service';
import { shortProductName } from '../showcase/order-product-name';
import type { DesignTaskDto, FromOrderDto } from './dto/design-task.dto';
import { DesignOrder, type DesignOrderDocument } from './design-order.schema';
import { DESIGN_STATUSES, DesignTask, type DesignStatus, type DesignTaskDocument } from './design-task.schema';
import { designProduction, presentTasks } from './design-present';
import { designLineAllowed, loadDesignLineLocks, loadDesignProducts } from './design-lines';

type Doc = Record<string, unknown>;
type DistributionMode = 'manual' | 'board' | 'auto';
const isDup = (e: unknown) => (e as { code?: number }).code === 11000;
const normalizeSpec = (spec: DesignTaskDto['spec']) => {
  const fields = Object.entries(spec ?? {}).map(([key, value]) => [key, String(value ?? '').trim()] as const);
  return fields.some(([, value]) => value) ? Object.fromEntries(fields) : null;
};

/**
 * «Проектирование» (ПРЖ-3): задачи на чертежи под позиции заказов и свободные задачи.
 * Номер D-N — сквозной счётчик (после удаления не повторяется). На позицию — одна открытая задача
 * (замок `openIncomeId`, уникальный). Срок и приоритет заказа берутся при выдаче, не копируются.
 */
@Injectable()
export class DesignService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(DesignTask.name) private readonly model: Model<DesignTaskDocument>,
    private readonly counters: CounterService,
    @InjectModel(DesignOrder.name) private readonly designOrders: Model<DesignOrderDocument>,
    private readonly notices: NotificationsService,
    private readonly orders: ProductionOrdersService,
    @Optional() private readonly zones?: ZonesService,
  ) {}

  private readonly log = new Logger(DesignService.name);

  private db() { return this.connection.db!; }
  private userOid(userId?: string) { return userId && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : undefined; }

  async list(q: Record<string, unknown> = {}) {
    const p = parseList(q, { sortable: ['seq', 'completedAt', 'createdAt', 'deletedAt'], defaultSort: 'seq', defaultLimit: 100, maxLimit: 500 });
    const base: Doc = { deletedAt: p.deleted ? { $ne: null } : null };
    if (q.assigneeId) base.assigneeId = { $in: oids(q.assigneeId) };
    if (q.orderId) base.orderId = { $in: oids(q.orderId) };
    if (p.search) base.$or = await this.searchClauses(String(q.search).trim(), p.search);
    if (!p.deleted) Object.assign(base, await designTaskVisibility(this.db(), base));
    const full: Doc = { ...base };
    const asked = await this.db().collection('designnotes').distinct('taskId', { needsAnswer: true, deletedAt: null });
    if (q.needsAnswer === '1') full._id = { $in: asked };
    if (q.status) {
      const want = String(q.status).split(',').map((s) => s.trim()).filter(Boolean);
      const bad = want.find((s) => !(DESIGN_STATUSES as readonly string[]).includes(s));
      if (bad) throw new BadRequestException(`Неизвестный статус «${bad}»: queue, work, done или paused`);
      full.status = { $in: want };
    }
    // «Завершены» — по дате завершения, свежие сверху; остальные — по номеру
    const sort = q.status === 'done' && !q.sort ? { completedAt: -1, _id: -1 } : { ...p.sort, _id: Object.values(p.sort)[0] };
    const [docs, total, byStatus, askedN] = await Promise.all([
      this.model.find(full).setOptions({ includeSoftDeleted: true }).sort(sort as never).skip(p.skip).limit(p.limit).lean().exec(),
      this.model.countDocuments(full).setOptions({ includeSoftDeleted: true }).exec(),
      this.model.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]).exec(),
      // «Есть вопрос без ответа (N)» — при текущих статусе, поиске, исполнителе, заказе
      this.model.countDocuments({ ...full, _id: { $in: asked } }).setOptions({ includeSoftDeleted: true }).exec(),
    ]);
    const counts: Record<string, number> = Object.fromEntries(DESIGN_STATUSES.map((s) => [s, 0]));
    for (const r of byStatus) counts[String(r._id)] = r.n;
    counts.all = DESIGN_STATUSES.reduce((a, s) => a + counts[s], 0);
    counts.needsAnswer = askedN;
    return { items: await presentTasks(this.connection, docs as Doc[]), total, page: p.page, limit: p.limit, counts };
  }

  /** Поиск по своим и выводимым названиям задачи, D-N, заказу и изделию. */
  private async searchClauses(text: string, re: RegExp): Promise<Doc[]> {
    const sourceRe = new RegExp(text.split(/\s+/).map(escapeRe).join('\\s+'), 'i');
    const [orders, prods, incomes] = await Promise.all([
      this.db().collection('salesorders').find({ deletedAt: null, $or: [{ orderNo: re }, { productionNo: re }, { customer: re }] }, { projection: { _id: 1 } }).limit(200).toArray(),
      this.db().collection('products').find({ deletedAt: null, $or: [{ name: re }, { sku: re }] }, { projection: { _id: 1 } }).limit(200).toArray(),
      this.db().collection('incomes').find(
        { deletedAt: null, cancelledAt: null, productId: null, title: sourceRe }, { projection: { title: 1 } },
      ).toArray(),
    ]);
    const clauses: Doc[] = [{ title: re }];
    const num = text.match(/^d?-?(\d+)$/i);
    if (num) clauses.push({ seq: Number(num[1]) });
    if (orders.length) clauses.push({ orderId: { $in: orders.map((o) => o._id) } });
    if (prods.length) clauses.push({ productId: { $in: prods.map((x) => x._id) } });
    const sourceIds = incomes.filter((line) => sourceRe.test(shortProductName(line.title))).map((line) => line._id);
    if (sourceIds.length) clauses.push({ incomeId: { $in: sourceIds }, productId: null, title: { $in: [null, ''] } });
    return clauses;
  }

  private async findRaw(id: string, deleted = false) {
    const doc = await this.model.findOne({ _id: oid(id, 'задачи'), deletedAt: deleted ? { $ne: null } : null }).setOptions({ includeSoftDeleted: true }).lean().exec();
    if (!doc) throw new NotFoundException(deleted ? 'Задачи нет в корзине' : 'Задача не найдена');
    return doc as Doc;
  }

  private async presentOne(id: string) {
    return (await presentTasks(this.connection, [await this.findRaw(id)]))[0];
  }

  async get(id: string) {
    const task = await this.findRaw(id);
    const [[view], production] = await Promise.all([presentTasks(this.connection, [task]), designProduction(this.connection, task)]);
    return { ...view, production };
  }

  /** Правила состояния: «в работе» — с исполнителем, «приостановлена» — с причиной. */
  private checkState(status: DesignStatus, assigneeId: unknown, pauseReason: unknown) {
    if (status === 'work' && !assigneeId) throw new BadRequestException('Назначьте исполнителя, чтобы взять задачу в работу');
    if (status === 'paused' && !String(pauseReason ?? '').trim()) throw new BadRequestException('Укажите причину приостановки');
    if (status === 'cancelled' && !String(pauseReason ?? '').trim()) throw new BadRequestException('Укажите причину отмены');
  }

  private async checkPerson(id: Types.ObjectId) {
    if (!(await this.db().collection('persons').findOne({ _id: id, deletedAt: null }, { projection: { _id: 1 } }))) throw new BadRequestException('Сотрудник не найден — выберите из списка');
  }

  /** ЗО-3: задача без исполнителя — тем, кто раздаёт проектирование (зона «Распределение»). */
  private async notifyUnassigned(task: Doc, actorId?: string) {
    const name = String(task.title || (task.seq ? `D-${task.seq}` : 'Задача проектирования'));
    await this.zones?.notifyZone('design_dispatch', { type: 'task_unassigned', text: `Задача без исполнителя: ${name}`, href: `#design?open=${String(task._id)}` }, { actorId });
  }

  /** Уведомление исполнителю: задача назначена. Сотрудник связан со входом через persons.userId; нет связи — не шлём. */
  private async notifyAssigned(task: Doc, assigneeId: unknown, actorId?: string) {
    try {
      if (!assigneeId) return;
      if (this.zones) {
        const name = String(task.title || (task.seq ? `D-${task.seq}` : 'Задача проектирования'));
        await this.zones.notifyZone('design', { type: 'task_assigned', text: `Вам назначена задача проектирования: ${name}`, href: `#design?open=${String(task._id)}` }, { personId: assigneeId, actorId });
        return;
      }
      const p = await this.db().collection('persons').findOne({ _id: assigneeId as Types.ObjectId }, { projection: { userId: 1 } });
      if (!p?.userId) return;
      const name = String(task.title || (task.seq ? `D-${task.seq}` : 'Задача проектирования'));
      await this.notices.safe({ userId: p.userId as Types.ObjectId, type: 'task_assigned', text: `Вам назначена задача проектирования: ${name}`, href: `#design?open=${String(task._id)}` }, actorId);
    } catch (e) {
      this.log.warn(`Уведомление исполнителю не отправлено: ${(e as Error).message}`);
    }
  }

  private async checkProduct(id: Types.ObjectId) {
    if (!(await this.db().collection('products').findOne({ _id: id, deletedAt: null }, { projection: { _id: 1 } }))) throw new BadRequestException('Изделие не найдено — выберите из списка');
  }

  /** Своё значение срока: '' / null — убрать (снова из заказа). */
  private parseDeadline(v: string | null | undefined): Date | undefined {
    const d = v ? parseSheetDate(v) : undefined;
    if (v && !d) throw new BadRequestException('Срок — в формате ДД.ММ.ГГГГ');
    return d;
  }

  /** Фактический замок позиции даёт 409 с кодом задачи и причиной. */
  private async ensureNoOpen(incomeId: Types.ObjectId, orderId: unknown, exceptId?: Types.ObjectId, session?: ClientSession) {
    const lock = (await loadDesignLineLocks(this.db(), [incomeId], session)).get(String(incomeId));
    if (!lock || String(lock._id) === String(exceptId)) return;
    if (String(lock.orderId ?? '') !== String(orderId ?? '')) {
      throw new ConflictException(`Позиция занята задачей D-${lock.seq} прежнего договора`);
    }
    throw new ConflictException(`На эту позицию уже есть открытая задача D-${lock.seq}`);
  }

  /** Завершили: пустому «Кто проектировал» (products.designerId) изделия ставим исполнителя; заполненный не трогаем. */
  private async fillDesigner(productId: unknown, assigneeId: unknown) {
    if (!productId || !assigneeId) return;
    await fillProductDesigner(this.db(), productId as Types.ObjectId, assigneeId);
  }

  private async lineOf(incomeId: unknown, session?: ClientSession) {
    return incomeId ? this.db().collection('incomes').findOne(
      { _id: incomeId as Types.ObjectId, deletedAt: null }, { session, projection: DESIGN_LINE_PROJECTION },
    ) : null;
  }

  private async checkExistingLineWork(task: Doc, requiresLiveLine: boolean, session: ClientSession) {
    const line = await this.lineOf(task.incomeId, session);
    if (requiresLiveLine && (!line || String(line.orderId ?? '') !== String(task.orderId ?? ''))) {
      throw new ConflictException('У задачи проектирования больше нет действующей позиции в её договоре');
    }
    if (requiresLiveLine && line?.cancelledAt != null) throw new BadRequestException('Позиция заказа отменена');
    if (!line) return;
    const products = await loadDesignProducts(this.db(), [line], session);
    if (!designLineAllowed(line, products)) {
      throw new BadRequestException('Проектирование доступно только для позиций с изделиями');
    }
  }

  /** Метка «заказ на доске»: upsert по orderId, снимает «убрано» (deletedAt). Мягко удалённую запись находит includeSoftDeleted. */
  async markOrder(orderId: Types.ObjectId, userId?: string, session?: ClientSession) {
    const by = this.userOid(userId);
    const run = () => this.designOrders.updateOne(
      { orderId },
      { $set: { deletedAt: null }, $setOnInsert: { addedAt: new Date(), ...(by ? { addedBy: by } : {}) } },
      { upsert: true, ...(session ? { session } : {}) },
    ).setOptions({ includeSoftDeleted: true }).exec();
    try { await run(); } catch (e) { if (session || !isDup(e)) throw e; await run(); } // две вставки подряд: вторая уже находит запись
  }

  /** Метка — необязательный шаг после создания задачи: сбой не даёт 500, только запись в лог. */
  private async markQuiet(orderId: unknown, userId?: string) {
    if (!orderId) return;
    try { await this.markOrder(orderId as Types.ObjectId, userId); } catch (e) { this.log.warn(`Метка заказа на доске не поставлена: ${(e as Error).message}`); }
  }

  /** Вставка с номером D-N; гонка за позицию (уникальный замок) → 409. */
  private async insert(f: Doc, userId: string | undefined, session: ClientSession) {
    const status = (f.status as DesignStatus) ?? 'queue';
    const seq = await this.counters.nextSeq('DesignTask', 'D', session);
    try {
      const [doc] = await this.model.create([{
        ...f, status, seq, createdBy: this.userOid(userId),
        ...(f.incomeId && status !== 'done' ? { openIncomeId: f.incomeId } : {}),
        ...(status === 'done' ? { completedAt: new Date(), completedBy: this.userOid(userId) } : {}),
      }], { session });
      return doc.toObject() as unknown as Doc;
    } catch (e) {
      if (isDup(e)) throw new ConflictException('На эту позицию уже есть открытая задача');
      throw e;
    }
  }

  async create(dto: DesignTaskDto, userId?: string) {
    const status = dto.status ?? 'queue';
    this.checkState(status, dto.assigneeId, dto.pauseReason);
    if (dto.incomeId && status === 'done') throw new BadRequestException('Нельзя создать задачу сразу завершённой — сначала возьмите её в работу');
    const f: Doc = { status };
    if (dto.incomeId) {
      const line = await this.lineOf(oid(dto.incomeId, 'позиции'));
      if (!line) throw new NotFoundException('Позиция заказа не найдена');
      f.incomeId = line._id; f.orderId = line.orderId;
    } else if (!String(dto.title ?? '').trim()) throw new BadRequestException('Укажите название задачи или выберите позицию заказа');
    if (dto.productId) { f.productId = oid(dto.productId, 'изделия'); await this.checkProduct(f.productId as Types.ObjectId); }
    if (dto.assigneeId) { f.assigneeId = oid(dto.assigneeId, 'сотрудника'); await this.checkPerson(f.assigneeId as Types.ObjectId); }
    if (dto.title?.trim()) f.title = dto.title.trim();
    if (dto.note?.trim()) f.note = dto.note.trim();
    const spec = normalizeSpec(dto.spec);
    if (spec) f.spec = spec;
    if (status === 'paused' || status === 'cancelled') f.pauseReason = String(dto.pauseReason).trim();
    const manual: Doc = {};
    const deadline = this.parseDeadline(dto.deadline);
    if (deadline) manual.deadline = deadline;
    if (dto.priority) manual.priority = dto.priority;
    if (Object.keys(manual).length) f.manual = manual;
    const doc = await withDesignWrite(this.connection, null, f, async (session, line) => {
      if (line) await this.ensureNoOpen(line._id, line.orderId, undefined, session);
      const productId = f.productId ?? line?.productId;
      return this.insert({ ...f, ...(productId ? { productId } : {}) }, userId, session);
    });
    if (status === 'done') await this.fillDesigner(doc.productId, f.assigneeId);
    await this.markQuiet(f.orderId, userId);
    await this.notifyAssigned(doc, f.assigneeId, userId);
    if (!f.assigneeId) await this.notifyUnassigned(doc, userId);
    return this.presentOne(String(doc._id));
  }

  /** На доске распределяем позиции без задач и сохраняем метку в той же транзакции. */
  async fromOrder(dto: FromOrderDto, userId?: string, fromBoard = false) {
    const orderId = oid(dto.orderId, 'заказа');
    const want = dto.lineIds?.length ? oids(dto.lineIds.join(',')) : undefined;
    return this.distributeFromOrder(orderId, fromBoard || dto.onlyMissing ? 'board' : 'manual', userId, want);
  }

  private async distributeFromOrder(orderId: Types.ObjectId, mode: DistributionMode, userId?: string, want?: Types.ObjectId[]) {
    const { created, skipped, markManually } = await withOrderWrite(this.connection, [], async session => {
      const claimOrder = async () => {
        await claimWritableOrders(this.db(), session, [orderId]);
        const order = await this.db().collection('salesorders').findOne({ _id: orderId, deletedAt: null }, { session, projection: { stage: 1 } });
        if (!order) throw new NotFoundException('Заказ не найден');
        if (['closed', 'cancelled'].includes(order.stage)) throw new ConflictException('Договор закрыт или отменён');
      };
      if (mode !== 'auto') await claimOrder();
      const lines = await this.db().collection('incomes').find({ orderId, deletedAt: null, cancelledAt: null, ...(want ? { _id: { $in: want } } : {}) },
        { session, projection: { ...DESIGN_LINE_PROJECTION, matchingMode: 1 } }).sort({ lineNo: 1, createdAt: 1, _id: 1 }).toArray();
      if (want && lines.length !== new Set(want.map(String)).size) throw new BadRequestException('Некоторые позиции не из этого заказа или удалены');
      if (mode === 'auto' && lines.some((line) => line.matchingMode === 'manual')) return { created: [], skipped: 0 };
      const products = await loadDesignProducts(this.db(), lines, session);
      const eligible = lines.filter((line) => designLineAllowed(line, products));
      if (!eligible.length) return { created: [], skipped: lines.length };
      const locks = await loadDesignLineLocks(this.db(), eligible.map((line) => line._id), session);
      if (mode === 'auto') {
        const notReady = eligible.some((line) => {
          const lock = locks.get(String(line._id));
          return (!lock || String(lock.orderId) === String(orderId)) && isUnassigned(line);
        });
        if (notReady) return { created: [], skipped: 0 };
        await claimOrder();
      }
      const available = eligible.filter((line) => !locks.has(String(line._id)));
      const existing = mode !== 'manual' && available.length ? await this.model.find(
        { orderId, incomeId: { $in: available.map((line) => line._id) }, deletedAt: null }, { incomeId: 1 }, { session },
      ).lean().exec() : [];
      const taken = new Set(existing.map((task) => String(task.incomeId)));
      const created: Doc[] = [];
      for (const l of available) {
        if (!taken.has(String(l._id))) created.push(await this.insert({ status: 'queue', incomeId: l._id, orderId, ...(l.productId ? { productId: l.productId } : {}) }, userId, session));
      }
      if (mode === 'board' || (mode === 'auto' && created.length)) await this.markOrder(orderId, userId, session);
      return { created, skipped: lines.length - created.length, markManually: mode === 'manual' };
    });
    if (markManually) await this.markQuiet(orderId, userId);
    return { created: created.length, skipped, items: await presentTasks(this.connection, created) };
  }

  /**
   * Если доступные позиции уже сопоставлены, создать недостающие задачи и метку доски.
   * Договоры с живой строкой ручного источника требуют явного запуска.
   */
  async autoFromOrderIfReady(orderIdRaw: string | Types.ObjectId, userId?: string) {
    const orderId = typeof orderIdRaw === 'string' ? oid(String(orderIdRaw), 'заказа') : orderIdRaw;
    try {
      return await this.distributeFromOrder(orderId, 'auto', userId);
    } catch (e) {
      if (e instanceof ConflictException && (e.getResponse() as { code?: string }).code === 'ORDER_ARCHIVED') throw e;
      this.log.warn(`Авто проектирование заказа ${String(orderId)}: ${(e as Error).message}`);
      return { created: 0, skipped: 0 };
    }
  }

  async update(id: string, dto: DesignTaskDto, userId?: string) {
    const cur = await this.findRaw(id);
    // Привязать можно только свободную задачу (позиции ещё нет); переносить с позиции на позицию нельзя — создайте новую задачу
    const link: Doc = {};
    if (dto.incomeId !== undefined) {
      if (cur.incomeId) throw new BadRequestException('Позицию заказа у задачи менять нельзя — создайте новую задачу');
      if (!dto.incomeId) throw new BadRequestException('Укажите позицию заказа');
      const line = await this.lineOf(oid(dto.incomeId, 'позиции'));
      if (!line) throw new NotFoundException('Позиция заказа не найдена');
      link.incomeId = line._id; link.orderId = line.orderId;
    }
    const status = dto.status ?? (cur.status as DesignStatus);
    const assigneeId = dto.assigneeId === undefined ? cur.assigneeId : dto.assigneeId ? oid(dto.assigneeId, 'сотрудника') : null;
    const assigneeChanged = dto.assigneeId !== undefined && String(assigneeId ?? '') !== String(cur.assigneeId ?? '');
    const requiresLiveLine = (assigneeChanged && !!assigneeId) || (status === 'work' && cur.status !== 'work');
    const pausesQueue = status === 'paused' && cur.status === 'queue';
    const pauseReason = dto.pauseReason === undefined ? cur.pauseReason : dto.pauseReason.trim();
    this.checkState(status, assigneeId, pauseReason);
    const set: Doc = { status, ...link }, unset: Record<string, ''> = {};
    const put = (k: string, v: unknown) => (v === undefined || v === null || v === '' ? (unset[k] = '') : (set[k] = v));
    if (dto.assigneeId !== undefined) { if (assigneeId) await this.checkPerson(assigneeId as Types.ObjectId); put('assigneeId', assigneeId); }
    if (dto.productId !== undefined) {
      const pid = dto.productId ? oid(dto.productId, 'изделия') : null;
      if (pid) await this.checkProduct(pid);
      put('productId', pid);
    }
    if (dto.title !== undefined) put('title', dto.title.trim());
    if (dto.note !== undefined) put('note', dto.note.trim());
    if (dto.spec !== undefined) put('spec', normalizeSpec(dto.spec));
    if (dto.deadline !== undefined) put('manual.deadline', this.parseDeadline(dto.deadline));
    if (dto.priority !== undefined) put('manual.priority', dto.priority);
    if (status === 'paused' || status === 'cancelled') set.pauseReason = String(pauseReason).trim(); else unset.pauseReason = '';
    const wasDone = cur.status === 'done';
    if (status === 'done') {
      if (!wasDone) {
        set.completedAt = new Date();
        const by = this.userOid(userId); if (by) set.completedBy = by;
        unset.openIncomeId = '';
      }
    } else {
      unset.completedAt = ''; unset.completedBy = '';
      const lineId = (link.incomeId ?? cur.incomeId) as Types.ObjectId | undefined;
      if (lineId) set.openIncomeId = lineId;
    }
    let writtenProductId: unknown;
    try {
      writtenProductId = await withDesignWrite(this.connection, cur, link, async (session, line) => {
        if ((line && !wasDone) || (wasDone && set.openIncomeId)) {
          await this.ensureNoOpen((line?._id ?? set.openIncomeId) as Types.ObjectId, line?.orderId ?? cur.orderId, cur._id as Types.ObjectId, session);
        }
        if (cur.incomeId && (requiresLiveLine || pausesQueue)) await this.checkExistingLineWork(cur, requiresLiveLine, session);
        const fields = { ...set };
        if (line?.productId && !cur.productId && dto.productId === undefined) fields.productId = line.productId;
        await this.model.updateOne({ _id: cur._id }, { $set: fields, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { session }).exec();
        return fields.productId;
      });
    } catch (e) {
      if (isDup(e)) throw new ConflictException('На эту позицию уже есть открытая задача');
      throw e;
    }
    if (link.orderId) await this.markQuiet(link.orderId, userId);
    if (assigneeChanged) {
      await this.zones?.recordHandoff({ entity: 'designtask', entityId: cur._id, field: 'assigneeId', from: cur.assigneeId, to: assigneeId, byUserId: userId });
    }
    if (dto.assigneeId && assigneeChanged) await this.notifyAssigned(cur, assigneeId, userId);
    if (status !== cur.status) await this.orders.recheck(link.orderId ?? cur.orderId, userId); // «Проектирование завершено» мог закрыть последний пункт готовности
    if (status === 'done' && !wasDone) {
      const productId = 'productId' in unset ? undefined : writtenProductId ?? cur.productId ?? (await this.lineOf(cur.incomeId))?.productId;
      await this.fillDesigner(productId, assigneeId);
    }
    return this.get(id);
  }

  /** В корзину; замок позиции снимается — на неё можно завести новую задачу. */
  async remove(id: string) {
    const cur = await this.findRaw(id);
    await withDesignWrite(this.connection, cur, null, session => this.model.updateOne({ _id: cur._id }, { $set: { deletedAt: new Date() }, $unset: { openIncomeId: '' } }, { session }).exec());
    return { id, deleted: true };
  }

  async restore(id: string) {
    const cur = await this.findRaw(id, true);
    const lock = !!cur.incomeId && cur.status !== 'done';
    try {
      await withDesignWrite(this.connection, cur, null, async (session) => {
        if (lock) await this.ensureNoOpen(cur.incomeId as Types.ObjectId, cur.orderId, cur._id as Types.ObjectId, session);
        return this.model.updateOne({ _id: cur._id }, { $set: { deletedAt: null, ...(lock ? { openIncomeId: cur.incomeId } : {}) } }).setOptions({ includeSoftDeleted: true, session }).exec();
      });
    } catch (e) {
      if (isDup(e)) throw new ConflictException('На эту позицию уже есть открытая задача');
      throw e;
    }
    return this.presentOne(id);
  }
}
