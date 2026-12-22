import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { DesignBoardController } from './design-board.controller';
import { DesignController } from './design.controller';
import { DesignStickerController } from './design-sticker.controller';
import { DesignBoardService } from './design-board.service';
import { DesignService } from './design.service';
import { DesignStickerService } from './design-sticker.service';
import { DesignExtrasService } from './design-extras.service';
import { APP_SECTION_KEY } from '../../common/decorators/app-section.decorator';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const same = (a: unknown, b: unknown) => String(a) === String(b);

/** Мини-фильтр для запросов сервиса. */
function match(d: Row, f: Row): boolean {
  return Object.entries(f).every(([k, v]) => {
    if (k === '$and') return (v as Row[]).every((x) => match(d, x));
    if (k === '$or') return (v as Row[]).some((x) => match(d, x));
    if (k === '$nor') return !(v as Row[]).some((x) => match(d, x));
    const cur = d[k];
    if (v && typeof v === 'object' && !(v instanceof Types.ObjectId) && !(v instanceof Date) && !(v instanceof RegExp)) {
      if ('$ne' in v) return v.$ne === null ? cur != null : !same(cur, v.$ne);
      if ('$in' in v) return (v.$in as unknown[]).some((x) => x === null ? cur == null : same(x, cur));
    }
    if (v === null) return cur == null;
    if (v instanceof RegExp) return v.test(String(cur ?? ''));
    return same(cur, v);
  });
}

/** Коллекция в памяти: и «модель» Mongoose (цепочки), и сырая коллекция драйвера. */
class Coll {
  rows: Row[] = [];
  uniqueSparse?: string;
  private chain(result: () => unknown) {
    const c: Row = {};
    let skip = 0;
    let limit: number | undefined;
    const page = () => {
      const rows = result();
      return Array.isArray(rows) ? rows.slice(skip, limit === undefined ? undefined : skip + limit) : rows;
    };
    for (const m of ['sort', 'lean', 'setOptions']) c[m] = () => c;
    c.skip = (n: number) => { skip = n; return c; };
    c.limit = (n: number) => { limit = n; return c; };
    c.exec = async () => page();
    c.toArray = async () => page();
    c.then = (res: (v: unknown) => unknown) => Promise.resolve(page()).then(res);
    return c;
  }
  find = (f: Row = {}) => this.chain(() => this.rows.filter((d) => match(d, f)));
  findOne = (f: Row = {}) => this.chain(() => this.rows.find((d) => match(d, f)) ?? null);
  countDocuments = (f: Row = {}) => this.chain(() => this.rows.filter((d) => match(d, f)).length);
  aggregate = (pipe: Row[] = []) => this.chain(() => {
    const filtered = this.rows.filter((r) => match(r, pipe.find((x) => x.$match)?.$match ?? {}));
    const grp = pipe.find((x) => x.$group)?.$group as Row | undefined;
    const idKey = grp?._id;
    if (typeof idKey === 'string' && idKey !== '$status') { // incomes: число строк по полю
      const k = idKey.slice(1), g = new Map<string, number>();
      for (const r of filtered) g.set(String(r[k]), (g.get(String(r[k])) ?? 0) + 1);
      return [...g].map(([_id, n]) => ({ _id: this.rows.find((r) => String(r[k]) === _id)![k], n }));
    }
    if (idKey && typeof idKey === 'object') { // задачи: по заказу и статусу + затронутые позиции
      const g = new Map<string, Row>();
      for (const r of filtered) {
        const key = String(r.orderId) + '|' + r.status;
        const e = g.get(key) ?? { _id: { orderId: r.orderId, status: r.status }, n: 0, lines: [] };
        e.n++; if (r.incomeId && !e.lines.some((l: unknown) => same(l, r.incomeId))) e.lines.push(r.incomeId);
        g.set(key, e);
      }
      return [...g.values()];
    }
    const g: Record<string, number> = {};
    for (const r of filtered) g[r.status] = (g[r.status] ?? 0) + 1;
    return Object.entries(g).map(([_id, n]) => ({ _id, n }));
  });
  async create(d: Row): Promise<Row | Row[]> {
    if (Array.isArray(d)) return Promise.all(d.map(row => this.create(row) as Promise<Row>));
    const u = this.uniqueSparse;
    if (u && d[u] && this.rows.some((r) => same(r[u], d[u]))) throw Object.assign(new Error('E11000'), { code: 11000 });
    const row = { _id: new Types.ObjectId(), deletedAt: null, createdAt: new Date(), ...d };
    this.rows.push(row);
    return { ...row, toObject: () => row };
  }
  distinct = async (k: string, f: Row) => [...new Set(this.rows.filter((d) => match(d, f)).map((d) => d[k]))];
  failUpdate = false;
  updateOne = (f: Row, u: Row, o: Row = {}) => this.chain(() => {
    if (this.failUpdate) throw new Error('mongo недоступен');
    const row = this.rows.find((d) => match(d, f));
    if (!row && o.upsert) { this.rows.push({ _id: new Types.ObjectId(), ...f, ...(u.$setOnInsert ?? {}), ...(u.$set ?? {}) }); return { upsertedCount: 1 }; }
    if (!row) return { matchedCount: 0 };
    for (const [k, v] of Object.entries(u.$set ?? {})) {
      if (k.includes('.')) { const [a, b] = k.split('.'); row[a] = { ...(row[a] ?? {}), [b]: v }; } else row[k] = v;
    }
    for (const [k, v] of Object.entries(u.$addToSet ?? {})) if (!(row[k] ?? []).some((x: unknown) => same(x, v))) row[k] = [...(row[k] ?? []), v];
    for (const [k, v] of Object.entries(u.$pull ?? {})) row[k] = (row[k] ?? []).filter((x: unknown) => !same(x, v));
    for (const k of Object.keys(u.$unset ?? {})) {
      if (k.includes('.')) { const [a, b] = k.split('.'); if (row[a]) delete row[a][b]; } else delete row[k];
    }
    return { matchedCount: 1 };
  });
}

const sessionStub = () => Promise.resolve({ withTransaction: (write: () => Promise<unknown>) => write(), endSession: async () => undefined });

describe('DesignService', () => {
  let tasks: Coll, orders: Coll, incomes: Coll, persons: Coll, products: Coll, photos: Coll, marks: Coll, stickers: Coll;
  let work: Coll;
  let service: DesignService, board: DesignBoardService, stickerSvc: DesignStickerService, extras: DesignExtrasService;
  let seq: number;
  const id = () => new Types.ObjectId();
  let orderId: Types.ObjectId, prodId: Types.ObjectId, personId: Types.ObjectId, line1: Types.ObjectId, line2: Types.ObjectId;

  beforeEach(() => {
    [tasks, orders, incomes, persons, products, photos, marks, stickers] = [new Coll(), new Coll(), new Coll(), new Coll(), new Coll(), new Coll(), new Coll(), new Coll()];
    tasks.uniqueSparse = 'openIncomeId';
    seq = 0;
    work = new Coll();
    const by: Record<string, Coll> = { salesorders: orders, incomes, persons, products, photos, designtasks: tasks, designnotes: new Coll(), worktasks: work };
    const connection = { startSession: sessionStub, db: { collection: (n: string) => by[n] } };
    const counters = { nextSeq: jest.fn(async () => ++seq) };
    service = new DesignService(connection as never, tasks as never, counters as never, marks as never, { safe: async () => true } as never, { recheck: async () => undefined } as never);
    stickerSvc = new DesignStickerService(stickers as never);
    board = new DesignBoardService(connection as never, tasks as never, marks as never, service, stickerSvc);
    extras = new DesignExtrasService(connection as never, tasks as never, stickerSvc);
    orderId = id(); prodId = id(); personId = id(); line1 = id(); line2 = id();
    orders.rows.push({ _id: orderId, orderNo: '109-П', productionNo: '20-26', deletedAt: null, shipDate: new Date('2026-12-20'), productionDeadline: new Date('2026-12-01'), priority: 'urgent' });
    products.rows.push({ _id: prodId, name: 'Скамья', sku: '3410', photoIds: [], deletedAt: null });
    persons.rows.push({ _id: personId, lastName: 'Иванов', firstName: 'Пётр', deletedAt: null });
    incomes.rows.push(
      { _id: line1, orderId, lineNo: 7, title: 'Скамья парковая Цвет: графит', productId: prodId, amount: 5000, deletedAt: null },
      { _id: line2, orderId, lineNo: 8, title: 'Урна. Цвет: чёрный', deletedAt: null },
    );
  });

  it.each([
    ['work', 'cancelled', 'work'],
    ['cancelled', 'queue', 'queue'],
    ['paused', 'done', 'paused'],
    ['done', 'cancelled', 'done'],
    ['cancelled', 'done', 'done'],
    ['done', 'done', 'done'],
  ])('C356: доска из задач %s и %s выбирает %s', async (first, second, expected) => {
    const pair = [first, second].map((status, index) => ({
      _id: id(), orderId, incomeId: line1, seq: index + 1, status, deletedAt: null,
    }));
    tasks.rows.push(...pair);
    const line = (await board.lines(String(orderId))).lines.find((row) => row.incomeId === String(line1));
    expect(line?.task).toMatchObject({ status: expected, id: String(pair[second === expected ? 1 : 0]._id) });
  });

  it('«в работе» без исполнителя и «приостановлена» без причины — 400', async () => {
    await expect(service.create({ title: 'Свободная', status: 'work' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create({ title: 'Свободная', status: 'paused' })).rejects.toBeInstanceOf(BadRequestException);
    const t = await service.create({ title: 'Свободная' });
    await expect(service.update(t.id, { status: 'work' })).rejects.toThrow('Назначьте исполнителя');
    await expect(service.update(t.id, { status: 'paused', pauseReason: '  ' })).rejects.toThrow('причину');
    const w = await service.update(t.id, { status: 'work', assigneeId: String(personId) });
    expect(w).toMatchObject({ status: 'work', assignee: { name: 'Иванов Пётр', initials: 'ИП' } });
  });

  it('карточка читает положение позиции в производстве независимо от изделия и завершения задачи проектирования', async () => {
    const standalone = await service.create({ title: 'Вне заказа' });
    expect((await service.get(standalone.id)).production).toEqual({ state: 'standalone' });
    const task = await service.create({ incomeId: String(line2), productId: String(prodId) });
    const detail = () => service.get(task.id);
    expect(await detail()).toMatchObject({ productId: String(prodId), production: { state: 'no-product' } });
    expect((await service.update(task.id, { status: 'done' })).production).toEqual({ state: 'no-product' });
    const actual = id();
    incomes.rows[1].productId = actual;
    products.rows.push({ _id: actual, name: 'Изделие позиции', deletedAt: new Date() });
    expect((await detail()).production).toEqual({ state: 'no-product' });
    products.rows[1].deletedAt = null;
    expect((await detail()).production).toEqual({ state: 'ready-for-review', productId: String(actual) });
    work.rows.push({ incomeId: line2, seq: 15, status: 'done' }, { openIncomeId: line2, seq: 16, deletedAt: new Date() });
    expect((await detail()).production.state).toBe('ready-for-review');
    work.rows.push({ openIncomeId: line2, seq: 17, note: 'Внутренняя запись цеха' });
    expect((await detail()).production).toEqual({ state: 'in-work', productId: String(actual), workCode: 'W-17' });
    orders.rows[0].activeArchiveVersion = 1;
    expect((await detail()).production).toEqual({ state: 'contract-closed', productId: String(actual) });
    incomes.rows[1].cancelledAt = new Date();
    expect((await detail()).production).toEqual({ state: 'no-position' });
    incomes.rows[1].cancelledAt = null;
    incomes.rows[1].orderId = id();
    expect((await detail()).production).toEqual({ state: 'no-position' });
    const lookup = jest.spyOn(work, 'findOne');
    expect((await service.list()).items[0]).not.toHaveProperty('production');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('свободная задача: нужно название; свои срок и приоритет; ответ без цен', async () => {
    await expect(service.create({})).rejects.toBeInstanceOf(BadRequestException);
    const t = await service.create({ title: 'Эскиз стенда', deadline: '15.11.2026', priority: 'high' });
    expect(t).toMatchObject({ code: 'D-1', title: 'Эскиз стенда', priority: 'high', priorityFromOrder: false, deadlineFromOrder: false, orderId: null });
    expect(String(t.deadline).length).toBeGreaterThan(0);
    expect(JSON.stringify(t)).not.toMatch(/amount|price|sum/i);
  });

  it('from-order: задача на позицию, повтор — 0 новых; срок (изготовление → отгрузка) и приоритет из заказа', async () => {
    const r = await service.fromOrder({ orderId: String(orderId) });
    expect(r).toMatchObject({ created: 2, skipped: 0 });
    expect(r.items.map((i) => i.title)).toEqual(['Чертежи 3410 № 20-26 поз 7', 'Урна']);
    expect(r.items[0]).toMatchObject({ priority: 'urgent', priorityFromOrder: true, deadlineFromOrder: true, sku: '3410', productName: 'Скамья', lineNo: 7 });
    expect(r.items[0].deadline).toEqual(new Date('2026-12-01'));
    expect(await service.fromOrder({ orderId: String(orderId) })).toMatchObject({ created: 0, skipped: 2, items: [] });
    expect(tasks.rows).toHaveLength(2);
    // выбранные позиции; чужая позиция — 400
    await expect(service.fromOrder({ orderId: String(orderId), lineIds: [String(id())] })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('автораспределение ждёт физические позиции и пропускает услуги при создании', async () => {
    const o = id();
    orders.rows.push({ _id: o, orderNo: '37-26', productionNo: '37-26', stage: 'new', deletedAt: null });
    const a = id(); const frame = id(); const bought = id();
    const boughtId = id(); const catalogService = id(); const catalogWork = id();
    products.rows.push({ _id: boughtId, name: 'Покупное изделие', kind: 'good' }, { _id: catalogService, kind: 'service' }, { _id: catalogWork, kind: 'work' });
    incomes.rows.push(
      { _id: a, orderId: o, lineNo: 1, title: 'А', deletedAt: null },
      { _id: frame, orderId: o, lineNo: 2, title: 'Монтажная рама', lineType: 'product', productId: prodId },
      { _id: bought, orderId: o, lineNo: 3, title: 'Комплект опор', productId: boughtId },
      { _id: id(), orderId: o, lineNo: 4, title: 'Выезд специалиста', lineType: 'service', serviceId: id() },
      { _id: id(), orderId: o, lineNo: 5, title: 'Подключение', productId: catalogService },
      { _id: id(), orderId: o, lineNo: 6, title: 'Испытание', productId: catalogWork },
      { _id: id(), orderId: o, lineNo: 7, title: 'Наладка', serviceId: id() },
      { _id: id(), orderId: o, lineNo: 8, title: 'Подключение из каталога', lineType: 'product', productId: catalogService },
      { _id: id(), orderId: o, lineNo: 9, title: 'Испытание из каталога', lineType: 'product', productId: catalogWork },
    );
    expect(await service.autoFromOrderIfReady(o)).toMatchObject({ created: 0, skipped: 0 });
    expect(tasks.rows.filter((t) => String(t.orderId) === String(o))).toHaveLength(0);
    incomes.rows.find((r) => String(r._id) === String(a))!.matchStatus = 'none'; // «не изделие»
    const r = await service.autoFromOrderIfReady(String(o));
    expect(r).toMatchObject({ created: 2, skipped: 7 });
    expect(r).toMatchObject({ items: [{ incomeId: String(frame) }, { incomeId: String(bought) }] });
    expect(marks.rows.some((m) => String(m.orderId) === String(o) && !m.deletedAt)).toBe(true);
    expect(await service.autoFromOrderIfReady(o)).toMatchObject({ created: 0, skipped: 9 });
  });

  it('автозапуск после завершения и добавления строки создаёт задачу только на новую позицию', async () => {
    incomes.rows[1].productId = prodId;
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 2 });
    await service.update(String(tasks.rows[0]._id), { status: 'done' });
    const next = id();
    incomes.rows.push({ _id: next, orderId, productId: prodId });
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 1, skipped: 2, items: [{ incomeId: String(next) }] });
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 0, skipped: 3 });
    await expect(service.fromOrder({ orderId: String(orderId), lineIds: [String(line1)], onlyMissing: true })).resolves.toMatchObject({ created: 0 });
    await expect(service.fromOrder({ orderId: String(orderId), lineIds: [String(line1)] })).resolves.toMatchObject({ created: 1 });
  });

  it('автоповтор без новых позиций не возвращает снятую метку', async () => {
    incomes.rows[1].productId = prodId;
    await service.autoFromOrderIfReady(orderId);
    for (const task of tasks.rows) await service.update(String(task._id), { status: 'done' });
    await board.removeOrder(String(orderId));
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 0, skipped: 2 });
    expect(marks.rows[0].deletedAt).toBeInstanceOf(Date);
  });

  it.each(['board', 'auto', 'manual'] as const)('перенос строки: пакет %s пропускает фактический чужой замок и продолжает остальные строки', async (mode) => {
    const previous = await service.create({ incomeId: String(line1) });
    const nextOrder = id();
    const newLine = id();
    orders.rows.push({ _id: nextOrder, orderNo: 'Договор Б' });
    incomes.rows[0].orderId = nextOrder;
    incomes.rows.push({ _id: newLine, orderId: nextOrder, title: 'Своя позиция', productId: prodId });
    await board.addOrder({ orderId: String(nextOrder) });
    const distribute = () => mode === 'board' ? board.addOrder({ orderId: String(nextOrder), distribute: true })
      : mode === 'auto' ? service.autoFromOrderIfReady(nextOrder) : service.fromOrder({ orderId: String(nextOrder) });

    const movedLine = (await board.lines(String(nextOrder))).lines.find((line) => line.incomeId === String(line1));
    expect(movedLine).toMatchObject({ task: null, blockedByTask: { id: previous.id, code: previous.code, orderId: String(orderId) } });
    const nextBoard = () => board.board().then((result) => result.orders.find((row) => row.orderId === String(nextOrder)));
    expect(await nextBoard()).toMatchObject({ counts: { queue: 0, free: 1 } });
    await expect(service.create({ incomeId: String(line1) })).rejects.toThrow(`Позиция занята задачей ${previous.code} прежнего договора`);
    expect(await distribute()).toMatchObject({ created: 1, skipped: 1 });
    expect(await nextBoard()).toMatchObject({ counts: { queue: 1, free: 0 } });

    if (mode === 'board') {
      orders.rows[0].activeArchiveVersion = 1;
      await expect(service.update(previous.id, { status: 'done' })).rejects.toBeInstanceOf(ConflictException);
      expect(await nextBoard()).toMatchObject({ counts: { queue: 1, free: 0 } });
      delete orders.rows[0].activeArchiveVersion;
    }
    await service.update(previous.id, { status: 'done' });
    expect((await board.lines(String(nextOrder))).lines.find((line) => line.incomeId === String(line1))).toMatchObject({ task: null, blockedByTask: null });
    expect(await nextBoard()).toMatchObject({ counts: { queue: 1, done: 0, free: 1 } });
    expect(await distribute()).toMatchObject({ created: 1, skipped: 1 });
    expect(await nextBoard()).toMatchObject({ counts: { queue: 2, done: 0, free: 0 } });
    expect(await service.get(previous.id)).toMatchObject({ orderId: String(orderId), status: 'done' });
  });

  it('раскрытие сохраняет завершённую историю текущего договора и отдельно показывает чужой замок', async () => {
    const first = await service.create({ incomeId: String(line1) });
    await service.update(first.id, { status: 'done' });
    const previous = id(), locked = id();
    tasks.rows.push({ _id: locked, seq: 100, orderId: previous, incomeId: line1, openIncomeId: line1, status: 'queue' });
    expect((await board.lines(String(orderId))).lines[0]).toMatchObject({
      task: { id: first.id, status: 'done' }, blockedByTask: { id: String(locked), code: 'D-100', orderId: String(previous) },
    });
  });

  it('авто продолжает при чужом замке несопоставленной строки, корзина снимает замок, восстановление сохраняет чужое назначение', async () => {
    const old = await service.create({ incomeId: String(line2) });
    const nextOrder = id();
    const newLine = id();
    orders.rows.push({ _id: nextOrder });
    incomes.rows[1].orderId = nextOrder;
    incomes.rows.push({ _id: newLine, orderId: nextOrder, productId: prodId });
    expect(await service.autoFromOrderIfReady(nextOrder)).toMatchObject({ created: 1, skipped: 1, items: [{ incomeId: String(newLine) }] });
    await service.remove(old.id);
    const next = await service.create({ incomeId: String(line2) });
    await expect(service.restore(old.id)).rejects.toThrow(`Позиция занята задачей ${next.code} прежнего договора`);
    expect(await service.get(next.id)).toMatchObject({ orderId: String(nextOrder) });
    expect(await service.list({ deleted: '1' })).toMatchObject({ total: 1, items: [{ id: old.id, orderId: String(orderId) }] });
  });

  it('живая ручная строка выключает автораспределение, менеджер сохраняет явный запуск', async () => {
    Object.assign(incomes.rows[1], { lineType: 'service', matchingMode: 'manual', matchStatus: 'none' });
    const empty = id();
    orders.rows.push({ _id: empty });
    expect(await service.autoFromOrderIfReady(empty)).toMatchObject({ created: 0, skipped: 0 });
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 0, skipped: 0 });
    expect(tasks.rows).toHaveLength(0);
    expect(marks.rows).toHaveLength(0);
    expect(await service.fromOrder({ orderId: String(orderId) })).toMatchObject({ created: 1, skipped: 1 });
    await service.remove(String(tasks.rows[0]._id));
    incomes.rows[1].cancelledAt = new Date();
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 1, skipped: 0 });
  });

  it('ручные маршруты не выдают услуги и отменённые позиции, сохраняют 404/400 и ручную физическую позицию', async () => {
    const serviceLine = id(); const cancelled = id(); const missing = id(); const deleted = id(); const foreign = id();
    incomes.rows.push(
      { _id: serviceLine, orderId, lineType: 'service' }, { _id: cancelled, orderId, cancelledAt: new Date() },
      { _id: deleted, orderId, deletedAt: new Date() }, { _id: foreign, orderId: id() },
    );
    const free = await service.create({ title: 'Самостоятельная' });
    for (const incomeId of [serviceLine, cancelled].map(String)) {
      await expect(service.create({ incomeId })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.update(free.id, { incomeId })).rejects.toBeInstanceOf(BadRequestException);
    }
    for (const incomeId of [missing, deleted].map(String)) {
      await expect(service.create({ incomeId })).rejects.toThrow('Позиция заказа не найдена');
      await expect(service.update(free.id, { incomeId })).rejects.toThrow('Позиция заказа не найдена');
    }
    for (const line of [deleted, foreign, cancelled]) {
      await expect(service.fromOrder({ orderId: String(orderId), lineIds: [String(line)] })).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(await service.fromOrder({ orderId: String(orderId), lineIds: [String(serviceLine)] })).toMatchObject({ created: 0, skipped: 1 });
    expect(await service.update(free.id, { incomeId: String(line2) })).toMatchObject({ incomeId: String(line2), productId: null });
    expect(await board.addOrder({ orderId: String(orderId), distribute: true })).toMatchObject({ created: 1, skipped: 2 });
    incomes.rows[1].cancelledAt = new Date();
    await expect(service.update(free.id, { assigneeId: String(personId) })).rejects.toThrow('Позиция заказа отменена');
    expect(await service.get(free.id)).toMatchObject({ assigneeId: null });
  });

  it('заказ только из услуг не создаёт задачи и автоматическую метку', async () => {
    incomes.rows[0].lineType = 'service';
    incomes.rows[1].matchStatus = 'none';
    expect(await service.autoFromOrderIfReady(orderId)).toMatchObject({ created: 0, skipped: 2 });
    expect(await board.addOrder({ orderId: String(orderId), distribute: true })).toMatchObject({ created: 0, skipped: 2 });
    expect(tasks.rows).toHaveLength(0);
    expect(marks.rows).toHaveLength(0);
  });

  it('проверяет изменение типа и договора между предварительным чтением и транзакцией', async () => {
    const read = incomes.findOne;
    jest.spyOn(incomes, 'findOne')
      .mockImplementationOnce(read)
      .mockImplementationOnce((filter) => {
        incomes.rows[0].lineType = 'service';
        return read(filter);
      });
    await expect(service.create({ incomeId: String(line1) })).rejects.toBeInstanceOf(BadRequestException);
    const free = await service.create({ title: 'Свободная' });
    jest.spyOn(incomes, 'findOne')
      .mockImplementationOnce(read)
      .mockImplementationOnce((filter) => {
        incomes.rows[1].orderId = id();
        return read(filter);
      });
    await expect(service.update(free.id, { incomeId: String(line2) })).rejects.toThrow('Позиция сменила договор');
    expect(tasks.rows).toHaveLength(1);
    expect(await service.get(free.id)).toMatchObject({ incomeId: null });
    expect(marks.rows).toHaveLength(0);
  });

  it('очередь скрывает старую незанятую услугу до пагинации, оставляя карточку и исторические задачи', async () => {
    const hiddenLine = id(); const assignedLine = id(); const historyLine = id(); const cancelledLine = id();
    const hiddenTask = id(); const assignedTask = id(); const doneTask = id(); const cancelledTask = id(); const standalone = id();
    incomes.rows.push(...[hiddenLine, assignedLine, historyLine, cancelledLine].map((_id) => ({ _id, orderId, lineType: 'service' })));
    tasks.rows.push(
      { _id: hiddenTask, seq: 149, status: 'queue', orderId, incomeId: hiddenLine },
      { _id: assignedTask, seq: 150, status: 'queue', orderId, incomeId: assignedLine, assigneeId: personId },
      { _id: doneTask, seq: 151, status: 'done', orderId, incomeId: historyLine },
      { _id: cancelledTask, seq: 152, status: 'cancelled', orderId, incomeId: cancelledLine },
      { _id: standalone, seq: 153, status: 'queue', title: 'Самостоятельная' },
    );
    const page = await service.list({ status: 'queue', limit: 1 });
    expect(page).toMatchObject({ total: 2, counts: { queue: 2, done: 1, cancelled: 1, all: 4 } });
    expect(page.items.map((t) => t.id)).toEqual([String(assignedTask)]);
    expect((await service.list({ status: 'queue', page: 2, limit: 1 })).items.map((t) => t.id)).toEqual([String(standalone)]);
    expect(await service.list({ search: 'D-149' })).toMatchObject({ total: 0, counts: { all: 0 } });
    expect(await service.get(String(hiddenTask))).toMatchObject({ code: 'D-149', status: 'queue' });
    expect((await service.list({ status: 'done,cancelled' })).items.map((t) => t.id)).toEqual([String(doneTask), String(cancelledTask)]);

    const result = await board.board();
    expect(result.tasksTotal).toBe(2);
    expect(result.tasks.map((t) => t.id)).toEqual([String(assignedTask), String(standalone)]);
    expect(result.orders[0]).toMatchObject({ linesCount: 5, counts: { queue: 1, done: 1, cancelled: 1, free: 2 } });
    const lines = (await board.lines(String(orderId))).lines;
    expect(lines.map((l) => l.incomeId)).not.toContain(String(hiddenLine));
    expect(lines.map((l) => l.task?.id).filter(Boolean)).toEqual([assignedTask, doneTask, cancelledTask].map(String));
    expect(lines.filter((l) => l.task === null)).toHaveLength(2);
    expect(tasks.rows).toHaveLength(5);
  });

  it('снятие с доски разрешено, если единственная открытая задача — скрытая очередь услуги', async () => {
    incomes.rows[0].lineType = 'service';
    const task = id();
    tasks.rows.push({ _id: task, seq: 149, status: 'queue', orderId, incomeId: line1 });
    await board.addOrder({ orderId: String(orderId) });
    await expect(board.removeOrder(String(orderId))).resolves.toMatchObject({ removed: true });
    expect(await service.get(String(task))).toMatchObject({ code: 'D-149', status: 'queue' });
  });

  it('из прямой карточки скрытой услуги нельзя назначить исполнителя или начать работу, историю можно обновить', async () => {
    const hidden = id(), assigned = id();
    for (const line of incomes.rows) line.lineType = 'service';
    tasks.rows.push(
      { _id: hidden, seq: 149, status: 'queue', orderId, incomeId: line2, openIncomeId: line2 },
      { _id: assigned, seq: 150, status: 'work', orderId, incomeId: line1, openIncomeId: line1, assigneeId: personId },
    );
    for (const dto of [{ assigneeId: String(personId) }, { assigneeId: String(personId), status: 'work' }, { status: 'paused', pauseReason: 'Пауза' }] as const) {
      await expect(service.update(String(hidden), dto)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(await service.update(String(hidden), { note: 'Пояснение' })).toMatchObject({ note: 'Пояснение', status: 'queue', assigneeId: null });
    expect(await service.update(String(hidden), { status: 'cancelled', pauseReason: 'Услуга' })).toMatchObject({ status: 'cancelled' });
    expect(await service.update(String(assigned), { note: 'Прежняя работа' })).toMatchObject({ assigneeId: String(personId), status: 'work' });
    expect(await service.update(String(assigned), { status: 'done' })).toMatchObject({ status: 'done' });
  });

  it.each(['queue', 'cancelled', 'done', 'paused', 'work'] as const)('строка услуги: статус %s не позволяет назначить нового сотрудника или начать работу', async (status) => {
    const taskId = id();
    incomes.rows[0].lineType = 'service';
    tasks.rows.push({ _id: taskId, seq: 149, status, orderId, incomeId: line1, pauseReason: 'История', ...(status === 'work' ? { assigneeId: id() } : {}) });
    await expect(service.update(String(taskId), { assigneeId: String(personId) })).rejects.toBeInstanceOf(BadRequestException);
    if (status !== 'work') await expect(service.update(String(taskId), { assigneeId: String(personId), status: 'work' })).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.get(String(taskId))).toMatchObject({ status });
    incomes.rows[0].lineType = 'product';
    expect(await service.update(String(taskId), { assigneeId: String(personId), status: 'work' })).toMatchObject({ status: 'work', assigneeId: String(personId) });
  });

  it('рабочая очередь скрывает только задачу живой подходящей пары строка и договор', async () => {
    const next = id(), deletedLine = id(), missingLine = id(), cancelledLine = id(), deadKindLine = id(), deadProduct = id();
    const historical = id(), current = id(), deleted = id(), missing = id(), cancelled = id(), unknownKind = id();
    orders.rows.push({ _id: next });
    Object.assign(incomes.rows[0], { orderId: next, lineType: 'service' });
    incomes.rows.push(
      { _id: deletedLine, orderId, lineType: 'service', deletedAt: new Date() },
      { _id: cancelledLine, orderId, lineType: 'service', cancelledAt: new Date() },
      { _id: deadKindLine, orderId, productId: deadProduct },
    );
    products.rows.push({ _id: deadProduct, kind: 'service', deletedAt: new Date() });
    tasks.rows.push(
      { _id: historical, seq: 149, status: 'queue', orderId, incomeId: line1 },
      { _id: current, seq: 150, status: 'queue', orderId: next, incomeId: line1 },
      { _id: deleted, seq: 151, status: 'queue', orderId, incomeId: deletedLine },
      { _id: missing, seq: 152, status: 'queue', orderId, incomeId: missingLine },
      { _id: cancelled, seq: 153, status: 'queue', orderId, incomeId: cancelledLine },
      { _id: unknownKind, seq: 154, status: 'queue', orderId, incomeId: deadKindLine },
    );
    const remaining = [historical, deleted, missing, cancelled, unknownKind].map(String);
    const list = await service.list({ status: 'queue' });
    expect(list).toMatchObject({ total: 5, counts: { queue: 5 } });
    expect(list.items.map((task) => task.id)).toEqual(remaining);
    const b = await board.board();
    expect(b.tasks.map((task) => task.id)).toEqual(remaining);
    expect(b.orders).toMatchObject([{ orderId: String(orderId), counts: { queue: 5 } }]);
    expect((await board.lines(String(orderId))).lines).toContainEqual(expect.objectContaining({ incomeId: String(deadKindLine), task: expect.objectContaining({ id: String(unknownKind) }) }));
    const assigneeId = String(personId);
    expect(await service.update(String(unknownKind), { assigneeId })).toMatchObject({ assigneeId, status: 'queue' });
    expect(await service.update(String(unknownKind), { status: 'work' })).toMatchObject({ assigneeId, status: 'work' });
    await service.remove(String(unknownKind));
    expect(await service.create({ incomeId: String(deadKindLine), assigneeId })).toMatchObject({ incomeId: String(deadKindLine), assigneeId });
  });

  it.each(['удалена', 'отсутствует', 'перенесена'] as const)('исходная позиция %s: новый исполнитель и старт запрещены, история доступна', async (mode) => {
    const task = await service.create({ incomeId: String(line1) });
    if (mode === 'удалена') incomes.rows[0].deletedAt = new Date();
    else if (mode === 'отсутствует') incomes.rows.shift();
    else {
      const next = id();
      orders.rows.push({ _id: next });
      incomes.rows[0].orderId = next;
    }
    await expect(service.update(task.id, { assigneeId: String(personId) })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.update(task.id, { status: 'work', assigneeId: String(personId) })).rejects.toBeInstanceOf(ConflictException);
    expect(await service.get(task.id)).toMatchObject({ orderId: String(orderId), status: 'queue', assigneeId: null });
    expect(await service.update(task.id, { status: 'done' })).toMatchObject({ status: 'done', orderId: String(orderId) });
  });

  it('создание и правка одинаково сохраняют требования, чистят пробелы и принимают пустую спецификацию', async () => {
    const task = await service.create({ title: 'Спецификация', spec: { size: ' 50×100 ', raw: '   ' } });
    expect(task.spec).toEqual({ size: '50×100', raw: '' });
    expect(await service.get(task.id)).toMatchObject({ spec: { size: '50×100', raw: '' } });
    expect(await service.update(task.id, { spec: { size: ' 60×120 ' } })).toMatchObject({ spec: { size: '60×120' } });
    expect(await service.update(task.id, { spec: { size: '   ' } })).toMatchObject({ spec: null });
    expect(await service.create({ title: 'Пустая', spec: {} })).toMatchObject({ spec: null });
    expect(await service.update(task.id, { spec: null })).toMatchObject({ spec: null });
    expect(await service.create({ title: 'Прежний формат' })).toMatchObject({ spec: null });
  });

  it('очередь и таблица ищут видимый заголовок из живой позиции, когда у задачи отсутствуют название и изделие', async () => {
    incomes.rows[1].title = 'Урна\n парковая. Цвет: чёрный';
    const implicit = await service.create({ incomeId: String(line2) });
    const explicit = await service.create({ incomeId: String(line1), title: 'Чертёж опоры' });
    expect(implicit.title).toBe('Урна парковая');
    for (const q of [{}, { status: 'queue' }]) {
      expect(await service.list({ ...q, search: 'урна парковая' })).toMatchObject({ total: 1, items: [{ id: implicit.id }] });
    }
    expect((await service.list({ search: 'Цвет: чёрный' })).total).toBe(0);
    expect((await service.list({ search: 'Скамья парковая' })).total).toBe(0);
    expect((await service.list({ search: implicit.code })).items.map((t) => t.id)).toEqual([implicit.id]);
    expect((await service.list({ search: '20-26' })).total).toBe(2);
    expect((await service.list({ search: '3410' })).items.map((t) => t.id)).toEqual([explicit.id]);
    expect((await service.list({ search: '  ' })).total).toBe(2);
    incomes.rows[1].cancelledAt = new Date();
    expect((await service.list({ search: 'урна парковая' })).total).toBe(0);
  });

  it('срок и приоритет заказа меняются — задача видит новые, пока их не правили вручную', async () => {
    const [t] = (await service.fromOrder({ orderId: String(orderId) })).items;
    orders.rows[0].productionDeadline = undefined; orders.rows[0].priority = 'low';
    expect(await service.get(t.id)).toMatchObject({ priority: 'low', deadline: new Date('2026-12-20') });
    const m = await service.update(t.id, { priority: 'high', deadline: '01.01.2027' });
    expect(m).toMatchObject({ priority: 'high', priorityFromOrder: false, deadlineFromOrder: false });
    const back = await service.update(t.id, { priority: '', deadline: '' });
    expect(back).toMatchObject({ priority: 'low', priorityFromOrder: true });
  });

  it('вторая открытая задача на позицию — 409; после «Завершено» можно новую', async () => {
    const a = await service.create({ incomeId: String(line1) });
    await expect(service.create({ incomeId: String(line1) })).rejects.toBeInstanceOf(ConflictException);
    await service.update(a.id, { status: 'done' });
    const b = await service.create({ incomeId: String(line1) });
    expect(b.code).toBe('D-2');
    // вернуть завершённую в работу, пока есть открытая, нельзя
    await expect(service.update(a.id, { status: 'queue' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('свободную задачу можно привязать к позиции: заказ и замок встают; занятая позиция и смена привязки — отказ', async () => {
    const free = await service.create({ title: 'Из YouGile', note: 'YouGile D-9' });
    const busy = await service.create({ incomeId: String(line2) });
    await expect(service.update(free.id, { incomeId: String(line2) })).rejects.toBeInstanceOf(ConflictException);
    const linked = await service.update(free.id, { incomeId: String(line1) });
    expect(linked).toMatchObject({ incomeId: String(line1), orderId: String(orderId) });
    await expect(service.create({ incomeId: String(line1) })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.update(free.id, { incomeId: String(line2) })).rejects.toThrow('менять нельзя');
    expect(busy.incomeId).toBe(String(line2));
  });

  it('done: completedAt; пустой designerId изделия получает исполнителя, заполненный — не меняется', async () => {
    const a = await service.create({ incomeId: String(line1), assigneeId: String(personId), status: 'work' });
    const done = await service.update(a.id, { status: 'done' });
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(String(products.rows[0].designerId)).toBe(String(personId));

    const other = id();
    products.rows[0].designerId = other;
    const b = await service.create({ incomeId: String(line1), assigneeId: String(personId) });
    await service.update(b.id, { status: 'done' });
    expect(String(products.rows[0].designerId)).toBe(String(other));
  });

  it('D-N не повторяется после удаления; восстановление возвращает замок позиции', async () => {
    const a = await service.create({ incomeId: String(line1) });
    await service.remove(a.id);
    const b = await service.create({ incomeId: String(line1) });
    expect(b.code).toBe('D-2');
    await expect(service.restore(a.id)).rejects.toBeInstanceOf(ConflictException);
    await service.remove(b.id);
    expect((await service.restore(a.id)).code).toBe('D-1');
  });

  it('список: counts по статусам и фильтр по статусу', async () => {
    const a = await service.create({ title: 'Раз' });
    await service.create({ title: 'Два' });
    await service.update(a.id, { status: 'done' });
    const all = await service.list({});
    expect(all.counts).toEqual({ queue: 1, work: 0, done: 1, paused: 0, cancelled: 0, all: 2, needsAnswer: 0 });
    expect((await service.list({ status: 'queue' })).items.map((i) => i.title)).toEqual(['Два']);
    await expect(service.list({ status: 'xx' })).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('доска заказов (designorders)', () => {
    const order2 = () => {
      const o2 = id(); orders.rows.push({ _id: o2, orderNo: '21-26', customer: 'ООО Ромашка', deletedAt: null, stage: 'new' });
      const l = id(); incomes.rows.push({ _id: l, orderId: o2, lineNo: 1, title: 'Лавка', deletedAt: null });
      return { o2, l };
    };

    it('создание задачи по позиции ставит метку заказа; повтор метку не дублирует', async () => {
      await service.create({ incomeId: String(line1) });
      await service.create({ incomeId: String(line2) });
      expect(marks.rows).toHaveLength(1);
      expect(marks.rows[0]).toMatchObject({ deletedAt: null });
      expect(String(marks.rows[0].orderId)).toBe(String(orderId));
    });

    it('сбой метки не ломает создание задачи (необязательный шаг)', async () => {
      marks.failUpdate = true;
      const t = await service.create({ incomeId: String(line1) });
      expect(t.code).toBe('D-1');
      expect(marks.rows).toHaveLength(0);
    });

    it('гонка за позицию: из двух параллельных созданий одно проходит, второе — 409', async () => {
      const r = await Promise.allSettled([service.create({ incomeId: String(line1) }), service.create({ incomeId: String(line1) })]);
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
      expect(bad.reason).toBeInstanceOf(ConflictException);
    });

    it('создать сразу «завершённой» по позиции нельзя — 400', async () => {
      await expect(service.create({ incomeId: String(line1), status: 'done' })).rejects.toThrow('сразу завершённой');
    });

    it('POST: повтор безопасен; distribute создаёт задачи один раз; неизвестный заказ — 404', async () => {
      expect(await board.addOrder({ orderId: String(orderId) })).toEqual({ orderId: String(orderId), created: 0, skipped: 0 });
      await board.addOrder({ orderId: String(orderId) });
      expect(marks.rows).toHaveLength(1);
      expect(await board.addOrder({ orderId: String(orderId), distribute: true })).toEqual({ orderId: String(orderId), created: 2, skipped: 0 });
      expect(await board.addOrder({ orderId: String(orderId), distribute: true })).toEqual({ orderId: String(orderId), created: 0, skipped: 2 });
      expect(tasks.rows).toHaveLength(2);
      expect(marks.rows).toHaveLength(1);
      await expect(board.addOrder({ orderId: String(id()) })).rejects.toThrow('Заказ не найден');
    });

    it('очередь считает действующие позиции, а распределение пропускает уже обработанные', async () => {
      const cancelled = await service.create({ incomeId: String(line1) });
      const finishedLine = id();
      incomes.rows.push({ _id: finishedLine, orderId, lineNo: 9, title: 'Готовая позиция' });
      const finished = await service.create({ incomeId: String(finishedLine) });
      await service.update(finished.id, { status: 'done' });
      await service.update(cancelled.id, { status: 'cancelled', pauseReason: 'Отменили позицию' });
      incomes.rows[0].cancelledAt = new Date();
      expect((await board.board()).orders[0]).toMatchObject({ linesCount: 2, counts: { free: 1, done: 1, cancelled: 1 } });
      expect(await board.addOrder({ orderId: String(orderId), distribute: true })).toMatchObject({ created: 1, skipped: 1 });
      expect((await board.board()).orders[0].counts).toMatchObject({ free: 0, queue: 1, done: 1 });
      expect(tasks.rows.filter((task) => same(task.incomeId, finishedLine))).toHaveLength(1);
      expect(tasks.rows.some((task) => same(task.incomeId, line2) && task.status === 'queue')).toBe(true);
    });

    it('ограничение списка не скрывает входящие заказы за старыми метками', async () => {
      await board.addOrder({ orderId: String(orderId) });
      orders.rows[0].activeArchiveVersion = 1;
      expect((await board.board()).orders[0].counts.free).toBe(0);
      for (let i = 0; i < 200; i++) {
        const older = id();
        orders.rows.push({ _id: older, orderNo: String(i) });
        marks.rows.push({ orderId: older, addedAt: new Date('2025-01-01') });
      }
      const { o2 } = order2();
      await board.addOrder({ orderId: String(o2) });
      const result = await board.board();
      expect(result.orders).toHaveLength(200);
      expect(result.ordersTotal).toBe(202);
      expect(result.orders[0]).toMatchObject({ orderId: String(o2), counts: { free: 1 } });
    });

    it('DELETE: с открытыми задачами — 409; без них — метка гаснет, задачи остаются; добавление после этого — та же запись', async () => {
      await board.addOrder({ orderId: String(orderId), distribute: true });
      await expect(board.removeOrder(String(orderId))).rejects.toBeInstanceOf(ConflictException);
      await expect(board.removeOrder(String(orderId))).rejects.toThrow('открытых задач: 2');
      for (const t of tasks.rows) await service.update(String(t._id), { status: 'done' });
      expect(await board.removeOrder(String(orderId))).toEqual({ orderId: String(orderId), removed: true });
      expect(marks.rows[0].deletedAt).toBeInstanceOf(Date);
      expect(tasks.rows).toHaveLength(2);
      expect((await board.board()).orders).toHaveLength(0);
      const addedAt = marks.rows[0].addedAt;
      await board.addOrder({ orderId: String(orderId) }); // upsert после мягкого удаления: без дубля и без 11000
      expect(marks.rows).toHaveLength(1);
      expect(marks.rows[0]).toMatchObject({ deletedAt: null, addedAt });
    });

    it('GET: метки ∪ открытые задачи; stage=new без метки/задач — нет; завершённые без метки и удалённые в CRM — нет; в базу не пишет', async () => {
      const { o2, l } = order2();
      const o3 = id(); orders.rows.push({ _id: o3, orderNo: '22-26', deletedAt: new Date() }); // удалён в CRM
      await board.addOrder({ orderId: String(orderId) });
      // открытая задача в заказе без метки: «подхват»
      tasks.rows.push({ _id: id(), seq: 50, status: 'queue', orderId: o2, incomeId: l, deletedAt: null });
      // открытая задача в удалённом заказе и завершённая в заказе без метки
      tasks.rows.push({ _id: id(), seq: 51, status: 'queue', orderId: o3, incomeId: id(), deletedAt: null });
      const o4 = id(); orders.rows.push({ _id: o4, orderNo: '23-26', deletedAt: null });
      tasks.rows.push({ _id: id(), seq: 52, status: 'done', orderId: o4, incomeId: id(), deletedAt: null });
      tasks.rows.push({ _id: id(), seq: 53, status: 'queue', title: 'Без заказа', deletedAt: null });
      // этап new без метки и задач — на доску не попадает (только после распределения автоматом)
      const o5 = id(); orders.rows.push({ _id: o5, orderNo: '37-26', productionNo: '37-26', stage: 'new', deletedAt: null });
      incomes.rows.push({ _id: id(), orderId: o5, lineNo: 1, title: 'Геопластика', productId: id(), matchStatus: 'confirmed', deletedAt: null });
      const before = [marks.rows.length, tasks.rows.length, JSON.stringify(marks.rows)];

      const r = await board.board();
      expect(r.orders.map((o) => o.orderNo)).toEqual(['109-П', '21-26']);
      expect(r.ordersTotal).toBe(2);
      expect(r.orders[0]).toMatchObject({ orderId: String(orderId), customer: null, priority: 'urgent', linesCount: 2, counts: { queue: 0, work: 0, paused: 0, done: 0, free: 2 } });
      expect(r.orders[1]).toMatchObject({ orderNo: '21-26', customer: 'ООО Ромашка', addedAt: null, linesCount: 1, counts: { queue: 1, free: 0 } });
      expect(r.tasks.map((t) => t.seq)).toEqual([50, 53]);
      expect(r.tasksTotal).toBe(2);
      expect([marks.rows.length, tasks.rows.length, JSON.stringify(marks.rows)]).toEqual(before); // GET ничего не пишет
      expect(JSON.stringify(r)).not.toMatch(/amount|price|unitPrice|"sum"/i);
    });

    it('/lines: позиции с задачей и без; цен нет; чужой или удалённый заказ — 404', async () => {
      const a = await service.create({ incomeId: String(line1), assigneeId: String(personId), status: 'work' });
      const r = await board.lines(String(orderId));
      expect(r.lines.map((x) => x.lineNo)).toEqual([7, 8]);
      expect(r.lines[0]).toMatchObject({ incomeId: String(line1), sku: '3410', task: { id: a.id, code: 'D-1', status: 'work', assignee: { name: 'Иванов Пётр' } } });
      expect(r.lines[1].task).toBeNull();
      expect(JSON.stringify(r)).not.toMatch(/amount|price|5000/i);
      await expect(board.lines(String(id()))).rejects.toThrow('Заказ не найден');
    });

    it('права: чтение — все четыре роли, запись — admin и manager; раздел «Проектирование»', () => {
      const roles = (m: keyof DesignBoardController) => Reflect.getMetadata(ROLES_KEY, DesignBoardController.prototype[m]);
      expect(Reflect.getMetadata(APP_SECTION_KEY, DesignBoardController)).toEqual(['design']);
      expect(roles('get')).toEqual(['admin', 'director', 'manager', 'user']);
      expect(roles('lines')).toEqual(['admin', 'director', 'manager', 'user']);
      expect(roles('add')).toEqual(['admin', 'manager']);
      expect(roles('remove')).toEqual(['admin', 'manager']);
    });
  });
  describe('фото и стикеры', () => {
    const user = (uid: Types.ObjectId) => ({ id: String(uid), username: 'u', role: 'user' });
    it('сид системных стикеров идемпотентен; скрыть можно, удалить — нет', async () => {
      await stickerSvc.seedSystem(); await stickerSvc.seedSystem();
      const all = await stickerSvc.list();
      expect(all.map((x) => x.key)).toEqual(['assignee', 'deadline', 'priority', 'order', 'product']);
      await stickerSvc.update(all[1].id, { visible: false });
      await stickerSvc.seedSystem(); // скрытый не возвращается
      expect(stickers.rows.find((r) => r.key === 'deadline')!.visible).toBe(false);
      await expect(stickerSvc.remove(all[0].id)).rejects.toThrow('Системный стикер удалить нельзя');
      await expect(stickerSvc.update(all[0].id, { label: 'Другое' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('значения: число и состояние валидируются, пустое — $unset, чужой id и системный — 400', async () => {
      const num = await stickerSvc.create({ kind: 'number', label: 'Часы план', unit: 'ч' });
      const st = await stickerSvc.create({ kind: 'state', label: 'Чертёж', states: [{ label: 'Эскиз', color: '#ffcc00' }, { label: 'Утверждён' }] });
      await stickerSvc.seedSystem();
      const sys = (await stickerSvc.list()).find((x) => x.kind === 'system')!;
      const t = await service.create({ title: 'Свободная' });
      const stateId = st.states![0].id;
      const r = await extras.setStickers(t.id, { [num.id]: '8,5', [st.id]: stateId });
      expect(r.stickers).toEqual({ [num.id]: 8.5, [st.id]: stateId });
      await expect(extras.setStickers(t.id, { [num.id]: 'abc' })).rejects.toThrow('введите число');
      await expect(extras.setStickers(t.id, { [st.id]: 'нет такого' })).rejects.toThrow('выберите состояние');
      await expect(extras.setStickers(t.id, { [sys.id]: 1 })).rejects.toThrow('считается из полей');
      await expect(extras.setStickers(t.id, { '$where.x': 1 })).rejects.toBeInstanceOf(BadRequestException);
      await expect(extras.setStickers(t.id, { [String(id())]: 1 })).rejects.toThrow('Стикер не найден');
      expect((await extras.setStickers(t.id, { [num.id]: null })).stickers).toEqual({ [st.id]: stateId });
      // удалённый стикер: значение остаётся в задаче, но новое записать нельзя
      await stickerSvc.remove(num.id);
      await expect(extras.setStickers(t.id, { [num.id]: 1 })).rejects.toThrow('Стикер не найден');
    });

    it('доска отдаёт видимые стикеры один раз и stickers/photoIds у задач', async () => {
      await stickerSvc.seedSystem();
      const hide = (await stickerSvc.list())[0];
      await stickerSvc.update(hide.id, { visible: false });
      const t = await service.create({ title: 'Эскиз' });
      const ph = { _id: id(), storageUrl: '/uploads/a.jpg' };
      photos.rows.push(ph);
      await extras.addPhoto(t.id, String(ph._id));
      const r = await board.board();
      expect(r.stickers.map((x) => x.key)).toEqual(['deadline', 'priority', 'order', 'product']);
      expect(r.tasks[0]).toMatchObject({ photoIds: [String(ph._id)], stickers: {}, photo: '/uploads/a.jpg' });
    });

    it('фото: нет файла — 404; повтор не дублирует; удаление; user — только ничья или своя задача', async () => {
      const t = await service.create({ title: 'Эскиз' });
      await expect(extras.addPhoto(t.id, String(id()))).rejects.toThrow('Фото не найдено');
      const ph = { _id: id(), storageUrl: '/uploads/b.jpg' };
      photos.rows.push(ph);
      const uid = id();
      await extras.addPhoto(t.id, String(ph._id), user(uid)); // ничья — можно
      expect((await extras.addPhoto(t.id, String(ph._id), user(uid))).photoIds).toHaveLength(1);
      expect((await extras.removePhoto(t.id, String(ph._id), user(uid))).photoIds).toEqual([]);
      const mine = await service.create({ title: 'Чужая', assigneeId: String(personId) });
      await expect(extras.addPhoto(mine.id, String(ph._id), user(uid))).resolves.toBeDefined(); // вход ни с кем не связан — не ограничиваем
      persons.rows.push({ _id: id(), name: 'Другой', userId: uid }); // вход связан с другим сотрудником
      await expect(extras.addPhoto(mine.id, String(ph._id), user(uid))).rejects.toBeInstanceOf(ForbiddenException);
      persons.rows.pop();
      persons.rows[0].userId = uid; // сотрудник привязан к пользователю
      await expect(extras.addPhoto(mine.id, String(ph._id), user(uid))).resolves.toBeDefined();
      await extras.addPhoto(mine.id, String(ph._id), { id: String(id()), username: 'm', role: 'manager' }); // manager — любая
    });

    it('замена фото (РУ-1): новое на месте старого, порядок сохранён, лимит не мешает, журнал — «убрано»', async () => {
      const audit = { log: jest.fn() };
      const by: Record<string, Coll> = { salesorders: orders, incomes, persons, products, photos, designtasks: tasks, designnotes: new Coll() };
      const ex = new DesignExtrasService({ startSession: sessionStub, db: { collection: (n: string) => by[n] } } as never, tasks as never, stickerSvc, audit as never);
      const t = await service.create({ title: 'Эскиз' });
      const ph = [id(), id(), id()].map((x) => ({ _id: x, storageUrl: `/uploads/${x}.jpg` }));
      photos.rows.push(...ph);
      await ex.addPhoto(t.id, String(ph[0]._id));
      await ex.addPhoto(t.id, String(ph[1]._id));
      // заменить первое: новое на его месте, второе на своём; в журнале — парное «убрано»
      const r = await ex.addPhoto(t.id, String(ph[2]._id), undefined, String(ph[0]._id));
      expect(r.photoIds).toEqual([String(ph[2]._id), String(ph[1]._id)]);
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'designtask.photo.removed', entityType: 'DesignTask', entityId: t.id,
        details: { before: { photoId: String(ph[0]._id) }, after: { photoId: String(ph[2]._id) } },
      }));
      expect(audit.log.mock.calls.map(([event]) => event.action)).toEqual([
        'designtask.photo.added', 'designtask.photo.added', 'designtask.photo.removed', 'designtask.photo.added',
      ]);
      // заменяемого нет в задаче и файла нет — понятные отказы
      await expect(ex.addPhoto(t.id, String(ph[2]._id), undefined, String(ph[0]._id))).rejects.toThrow('Заменяемое фото не найдено');
      await expect(ex.addPhoto(t.id, String(id()), undefined, String(ph[1]._id))).rejects.toThrow('Фото не найдено');
      // на пределе (20) замена разрешена: число фото не растёт
      for (let k = 0; k < 18; k++) { const p = { _id: id(), storageUrl: '/uploads/x.jpg' }; photos.rows.push(p); await ex.addPhoto(t.id, String(p._id)); }
      const extra = { _id: id(), storageUrl: '/uploads/y.jpg' };
      photos.rows.push(extra);
      const full = await ex.addPhoto(t.id, String(extra._id), undefined, String(ph[2]._id));
      expect(full.photoIds).toHaveLength(20);
      expect(full.photoIds[0]).toBe(String(extra._id));
    });

    it('роли: фото и значения — admin/manager/user, настройки стикеров — admin', () => {
      const roles = (c: object, m: string) => Reflect.getMetadata(ROLES_KEY, (c as { prototype: Record<string, object> }).prototype[m]);
      expect(roles(DesignController, 'addPhoto')).toEqual(['admin', 'manager', 'user']);
      expect(roles(DesignController, 'setStickers')).toEqual(['admin', 'manager', 'user']);
      expect(roles(DesignController, 'update')).toEqual(['admin', 'manager']);
      for (const m of ['create', 'update', 'remove']) expect(roles(DesignStickerController, m)).toEqual(['admin']);
    });
  });
});
