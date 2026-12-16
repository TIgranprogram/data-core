import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { SupplyService } from './supply.service';
import { SUPPLY_RECEIVE_API_FLAG } from './supply-receive-flag';
import { receiptEvidence } from './supply-receive-replay';
import { SUPPLY_REQUEST_API_FLAG } from './supply-request-flag';
import { labelFromPriority, labelFromStatus, priorityFromLabel, statusFromLabel } from './supply-labels';

const flagsOn = { isEnabled: async () => true };

/** Цепочка запросов Mongoose — любой метод возвращает её же, exec отдаёт результат. */
const chain = (result: unknown) => {
  const c: Record<string, jest.Mock> = {};
  for (const m of ['sort', 'skip', 'limit', 'lean', 'select', 'setOptions', 'allowDiskUse', 'session']) c[m] = jest.fn(() => c);
  c.exec = jest.fn(async () => result);
  return c;
};

describe('supply-labels', () => {
  it('подпись → статус и оплата', () => {
    expect(statusFromLabel('✅ Заказать')).toEqual({ status: 'requested' });
    expect(statusFromLabel('⚙️ В работе')).toEqual({ status: 'ordered' });
    expect(statusFromLabel('💰 Оплачено')).toEqual({ status: 'ordered', paid: true });
    expect(statusFromLabel('☑️ Получено')).toEqual({ status: 'received' });
    expect(statusFromLabel('❌ Отменено')).toEqual({ status: 'cancelled' });
    expect(statusFromLabel('что-то')).toBeUndefined();
    expect(statusFromLabel('')).toBeUndefined();
  });
  it('статус и оплата → подпись (по умолчанию «Заказать»)', () => {
    expect(labelFromStatus('ordered', true)).toBe('💰 Оплачено');
    expect(labelFromStatus('ordered', false)).toBe('⚙️ В работе');
    expect(labelFromStatus(undefined)).toBe('✅ Заказать');
  });
  it('приоритет туда и обратно', () => {
    expect(priorityFromLabel('Срочно')).toBe('urgent');
    expect(priorityFromLabel('Низко')).toBe('low');
    expect(priorityFromLabel('Обычный')).toBe('normal');
    expect(priorityFromLabel(' ')).toBeUndefined();
    expect(labelFromPriority('urgent')).toBe('Срочно');
    expect(labelFromPriority(undefined)).toBe('Обычный');
  });
});

describe('C262 — флаг заявки', () => {
  const make = (flags: { isEnabled: jest.Mock }) => {
    const model = { create: jest.fn(), updateOne: jest.fn(), findOne: jest.fn(() => chain(null)), aggregate: jest.fn(() => chain([])) };
    const service = new SupplyService({} as never, model as never, {} as never, { safe: async () => true } as never, { recheck: async () => undefined } as never, {} as never, undefined, undefined, undefined, undefined, flags as never);
    return { service, model };
  };

  it('выключен — 409 на создание, правку и снятие, записи нет', async () => {
    const flags = { isEnabled: jest.fn(async () => false) };
    const { service, model } = make(flags);
    const id = String(new Types.ObjectId());
    await expect(service.create({ title: 'Болт' })).rejects.toMatchObject({ status: 409 });
    await expect(service.update(id, { title: 'Гайка' })).rejects.toMatchObject({ status: 409 });
    await expect(service.remove(id)).rejects.toMatchObject({ status: 409 });
    expect(flags.isEnabled).toHaveBeenCalledWith(SUPPLY_REQUEST_API_FLAG);
    expect(model.create).not.toHaveBeenCalled();
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('выключен — подсказка списка читается', async () => {
    const flags = { isEnabled: jest.fn(async () => false) };
    const { service } = make(flags);
    await expect(service.lookup({})).resolves.toMatchObject({ items: [], total: 0 });
    expect(flags.isEnabled).not.toHaveBeenCalled();
  });

  it('приход не спрашивает флаг карточки', async () => {
    const flags = { isEnabled: jest.fn(async (key: string) => key !== 'c265.supply.receive.api' && key !== 'c262.supply.requests.api') };
    const { service } = make(flags);
    await expect(service.receive('x', {})).rejects.toMatchObject({ status: 409 });
    await expect(service.rollbackReceipt('x', {}, { role: 'admin', username: 'boss' })).rejects.toMatchObject({ status: 409 });
    expect(flags.isEnabled).toHaveBeenCalledWith(SUPPLY_RECEIVE_API_FLAG);
    expect(flags.isEnabled).not.toHaveBeenCalledWith(SUPPLY_REQUEST_API_FLAG);
  });

  it('флаг прихода включён — кривой id по-прежнему 400', async () => {
    const flags = { isEnabled: jest.fn(async (key: string) => key === SUPPLY_RECEIVE_API_FLAG) };
    const { service } = make(flags);
    await expect(service.receive('x', {})).rejects.toThrow(BadRequestException);
    await expect(service.rollbackReceipt('x', {}, { role: 'admin', username: 'boss' })).rejects.toThrow(BadRequestException);
    expect(flags.isEnabled).not.toHaveBeenCalledWith(SUPPLY_REQUEST_API_FLAG);
  });
});

describe('SupplyService', () => {
  let colls: Record<string, Array<Record<string, unknown>>>;
  let model: { find: jest.Mock; findOne: jest.Mock; findById: jest.Mock; countDocuments: jest.Mock; aggregate: jest.Mock; create: jest.Mock; updateOne: jest.Mock; distinct: jest.Mock };
  let stock: { withRequestMaterial: jest.Mock; adoptArticle: jest.Mock; move: jest.Mock; receiveWithItem: jest.Mock };
  let service: SupplyService;
  let counters: { setSeqAtLeast: jest.Mock; nextSeq: jest.Mock };
  let insertAudit: jest.Mock;
  /** Текущая заявка (для findOne/findById по _id), последняя по номеру, дубль по clientUid. */
  let current: Record<string, unknown> | null;
  let last: Record<string, unknown> | null;
  let dup: Record<string, unknown> | null;

  const reqDoc = (extra: Record<string, unknown> = {}) => ({ _id: new Types.ObjectId(), title: 'Болт М10', qty: 10, status: 'requested', paid: false, ...extra });
  const setOf = (call = 0) => model.updateOne.mock.calls[call][1].$set;
  const createdFields = (call = 0) => {
    const [value] = model.create.mock.calls[call];
    return Array.isArray(value) ? value[0] : value;
  };

  beforeEach(() => {
    colls = {};
    current = null;
    last = null;
    dup = null;
    insertAudit = jest.fn(async () => ({ acknowledged: true }));
    const collection = (name: string) => ({
      insertOne: name === 'auditlogs' ? insertAudit : undefined,
      updateOne: jest.fn(async () => ({ matchedCount: 1 })),
      find: jest.fn(() => ({ toArray: async () => colls[name] ?? [], sort: () => ({ toArray: async () => colls[name] ?? [] }) })),
      findOne: jest.fn(async () => (colls[name] ?? [])[0] ?? null),
      countDocuments: jest.fn(async () => (colls[name] ?? []).length),
    });
    const connection = { db: { collection: jest.fn(collection) }, startSession: async () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => undefined }) };
    model = {
      find: jest.fn(() => chain([])),
      findOne: jest.fn((f: Record<string, unknown>) => chain(f.clientUid ? dup : f.num ? last : current)),
      findById: jest.fn(() => chain(current)),
      countDocuments: jest.fn(() => chain(0)),
      aggregate: jest.fn(() => chain([])),
      create: jest.fn(async (d: Record<string, unknown>) => { current = { _id: new Types.ObjectId(), ...(Array.isArray(d) ? d[0] : d) }; return Array.isArray(d) ? [current] : current; }),
      updateOne: jest.fn(() => chain({ matchedCount: 1 })),
      distinct: jest.fn(() => chain([])),
    };
    stock = {
      withRequestMaterial: jest.fn(async (_input, _scope, write) => write(new Types.ObjectId(), {})),
      adoptArticle: jest.fn(async () => undefined),
      move: jest.fn(async (...args: unknown[]) => { const first = args[3] as ((session: unknown) => Promise<void>) | undefined; if (first) await first({}); return {}; }),
      receiveWithItem: jest.fn(async (_input, _movement, _user, write) => {
        const materialId = new Types.ObjectId();
        await write({}, materialId);
        return String(materialId);
      }),
    };
    counters = { setSeqAtLeast: jest.fn(async () => undefined), nextSeq: jest.fn(async () => (Number(last?.num) || 0) + 1) };
    service = new SupplyService(connection as never, model as never, stock as never, { safe: async () => true } as never, { recheck: async () => undefined } as never, counters as never, undefined, undefined, undefined, undefined, flagsOn as never);
  });

  describe('lookup', () => {
    it('одна строка на название: лёгкие поля, имена поставщика и категории, количество заказов', async () => {
      const sid = new Types.ObjectId(), cid = new Types.ObjectId(), id = new Types.ObjectId();
      colls.organizations = [{ _id: sid, name: 'Поставщик' }];
      colls.categories = [{ _id: cid, name: 'Крепёж' }];
      model.aggregate.mockReturnValue(chain([{ _id: 'болт м10', count: 3, last: { _id: id, title: 'Болт М10', unit: 'шт', article: 'B10', categoryId: cid, supplierId: sid, priceHint: 12 } }]));
      const r = await service.lookup({ search: 'болт', limit: '5' });
      expect(r.total).toBe(1);
      expect(r.items[0]).toMatchObject({ id: String(id), title: 'Болт М10', unit: 'шт', article: 'B10', categoryId: String(cid), categoryName: 'Крепёж', supplierName: 'Поставщик', priceHint: 12, count: 3 });
      const pipe = model.aggregate.mock.calls[0][0];
      expect(pipe.find((x: Record<string, unknown>) => x.$limit)).toEqual({ $limit: 5 });
      expect(pipe[0].$match.$and).toHaveLength(1);
    });
  });

  describe('create', () => {
    it('без наименования и без позиции склада → BadRequest', async () => {
      await expect(service.create({ qty: 1 })).rejects.toThrow('Укажите наименование');
      await expect(service.create({ title: '  ' })).rejects.toThrow(BadRequestException);
      expect(model.create).not.toHaveBeenCalled();
    });

    it('с позицией склада наименование не обязательно', async () => {
      await service.create({ materialId: String(new Types.ObjectId()) });
      expect(model.create).toHaveBeenCalledTimes(1);
    });

    it('Н-1: позиция склада без названия — title = «в счёте», иначе короткое', async () => {
      colls.materials = [{ _id: new Types.ObjectId(), name: 'Болт', invoiceName: 'Болт М10х50 DIN933' }];
      await service.create({ materialId: String(new Types.ObjectId()) });
      expect(createdFields(0).title).toBe('Болт М10х50 DIN933');
      colls.materials = [{ _id: new Types.ObjectId(), name: 'Гайка' }];
      await service.create({ materialId: String(new Types.ObjectId()) });
      expect(createdFields(1).title).toBe('Гайка');
    });

    it('значения по умолчанию и номер = последний + 1', async () => {
      last = { num: 41 };
      await service.create({ title: 'Болт' });
      const arg = createdFields(0);
      expect(arg).toMatchObject({ title: 'Болт', status: 'requested', priority: 'normal', qty: 1, paid: false, num: 42 });
      expect(counters.setSeqAtLeast).toHaveBeenCalledWith('SupplyRequest', 'N', 41); // HARDEN-1 п.11: номер из счётчика, засеян максимумом
      expect(arg.requestDate).toBeInstanceOf(Date);
    });

    it('первая заявка получает номер 1; заданный номер не меняется', async () => {
      await service.create({ title: 'А' });
      expect(createdFields(0).num).toBe(1);
      await service.create({ title: 'Б', num: 500 });
      expect(createdFields(1).num).toBe(500);
    });

    it('clientUid уже есть — возвращает существующую заявку без создания', async () => {
      const id = new Types.ObjectId();
      dup = { _id: id, title: 'Дубль' };
      current = dup;
      const res = await service.create({ title: 'Дубль', clientUid: 'u1' });
      expect(model.create).not.toHaveBeenCalled();
      expect(res.id).toBe(String(id));
    });

    it('«Получено» при создании запрещено', async () => {
      await expect(service.create({ title: 'X', statusLabel: '☑️ Получено' })).rejects.toThrow(/Принять/);
      expect(model.create).not.toHaveBeenCalled();
    });

    it('«Оплачено» → status ordered, paid, paidAt', async () => {
      await service.create({ title: 'X', statusLabel: '💰 Оплачено' });
      const arg = createdFields(0);
      expect(arg).toMatchObject({ status: 'ordered', paid: true });
      expect(arg.paidAt).toBeInstanceOf(Date);
    });

    it('приоритет по подписи', async () => {
      await service.create({ title: 'X', priorityLabel: 'Срочно' });
      expect(createdFields(0).priority).toBe('urgent');
    });

    it('неверная дата счёта → BadRequest', async () => {
      await expect(service.create({ title: 'X', invoiceDate: 'abc' })).rejects.toThrow(/Дата счёта/);
    });

    it('тип счёта кладётся в sheetExtra, а не в корень', async () => {
      await service.create({ title: 'X', invoiceType: 'УПД' });
      const arg = createdFields(0);
      expect(arg.sheetExtra).toEqual({ invoiceType: 'УПД' });
      expect(Object.keys(arg)).not.toContain('sheetExtra.invoiceType');
    });

    it('заказ заказчика не найден → BadRequest', async () => {
      await expect(service.create({ title: 'X', salesOrderId: String(new Types.ObjectId()) })).rejects.toThrow('Заказ не найден');
    });

    it('привязка к заказу пишет подпись заказа в orderLabel', async () => {
      const so = new Types.ObjectId();
      colls.salesorders = [{ _id: so, orderNo: '15', customer: 'ООО Ромашка' }];
      await service.create({ title: 'X', salesOrderId: String(so) });
      expect(createdFields(0)).toMatchObject({ salesOrderId: so, orderLabel: 'Заказ № 15 · ООО Ромашка' });
    });

    it('поставщик берётся из существующей организации', async () => {
      const org = new Types.ObjectId();
      colls.organizations = [{ _id: org, name: 'ООО Метиз', type: ['supplier'] }];
      await service.create({ title: 'X', supplierName: 'ООО Метиз' });
      expect(createdFields(0).supplierId).toEqual(org);
    });

    it('артикул заявки предлагается и выбранной, и новой номенклатуре', async () => {
      const mid = new Types.ObjectId();
      await service.create({ title: 'X', materialId: String(mid), article: 'A-1' });
      expect(stock.adoptArticle).toHaveBeenCalledWith(mid, 'A-1', expect.stringContaining('заявка'));
      stock.adoptArticle.mockClear();
      await service.create({ title: 'Y', article: 'A-2' });
      expect(stock.adoptArticle).toHaveBeenCalledWith(createdFields(1).materialId, 'A-2', expect.any(String));
    });

    it('фото, которых нет в базе → NotFound', async () => {
      colls.photos = [];
      await expect(service.create({ title: 'X', photoIds: [String(new Types.ObjectId())] })).rejects.toThrow('Фото не найдено');
    });

    it('пишет автора при валидном userId', async () => {
      const uid = String(new Types.ObjectId());
      await service.create({ title: 'X' }, uid);
      expect(createdFields(0).createdBy).toEqual(new Types.ObjectId(uid));
    });
  });

  describe('restoreText', () => {
    const restoreNote = (id: string, dto: { expected: string | null; value: string | null }, scope: Parameters<SupplyService['restoreText']>[3]) =>
      service.restoreText(id, 'notes', dto, scope, {});

    it('условно заменяет одно примечание позиции оплаченного счёта', async () => {
      current = reqDoc({ notes: '$старое', invoiceId: new Types.ObjectId(), status: 'received', paid: true, article: 'М10', materialId: new Types.ObjectId() });
      await restoreNote(String(current._id), { expected: '$старое', value: ' новое ' }, null);
      expect(model.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update] = model.updateOne.mock.calls[0];
      expect(filter).toEqual({ _id: current._id, deletedAt: null, $expr: { $eq: [{ $ifNull: ['$notes', ''] }, { $literal: '$старое' }] } });
      expect(update).toEqual({ $set: { notes: 'новое', editedInApp: true } });
      expect(insertAudit).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({
        partial: true, before: expect.objectContaining({ notes: '$старое' }), after: expect.objectContaining({ notes: 'новое' }),
      }) }), model.updateOne.mock.calls[0][2]);
      expect(stock.adoptArticle).not.toHaveBeenCalled();
      expect(stock.move).not.toHaveBeenCalled();
    });

    it('null очищает примечание', async () => {
      current = reqDoc({ notes: 'Текущее' });
      await restoreNote(String(current._id), { expected: 'Текущее', value: null }, null);
      expect(model.updateOne.mock.calls[0][1]).toEqual({ $set: { editedInApp: true }, $unset: { notes: '' } });
    });

    it.each([undefined, null, ''])('пустое примечание %s принимается как expected: null', async notes => {
      current = reqDoc({ notes });
      await restoreNote(String(current._id), { expected: null, value: 'Заполнено' }, null);
      expect(setOf()).toEqual({ notes: 'Заполнено', editedInApp: true });
    });

    it('устаревшее ожидание, повтор и несовпадение при записи не меняют заявку', async () => {
      current = reqDoc({ notes: 'Новое' });
      await expect(restoreNote(String(current._id), { expected: 'Старое', value: 'Новое' }, null)).rejects.toMatchObject({ status: 409 });
      await expect(restoreNote(String(current._id), { expected: 'Новое', value: 'Новое' }, null)).rejects.toMatchObject({ status: 409 });
      expect(model.updateOne).not.toHaveBeenCalled();

      model.updateOne.mockReturnValue(chain({ matchedCount: 0 }));
      await expect(restoreNote(String(current._id), { expected: 'Новое', value: 'Другое' }, null)).rejects.toMatchObject({ status: 409 });
      expect(insertAudit).not.toHaveBeenCalled();
    });

    it('проверяет доступ к текущей категории перед записью', async () => {
      current = reqDoc({ notes: 'Текущее', categoryId: new Types.ObjectId() });
      await expect(restoreNote(String(current._id), { expected: 'Текущее', value: 'Новое' }, { zones: [], categoryIds: [], noCategory: false })).rejects.toMatchObject({ status: 403 });
      expect(model.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('мусорный id → BadRequest', async () => {
      await expect(service.update('abc', { title: 'X' })).rejects.toThrow(BadRequestException);
    });

    it('заявка не найдена → NotFound', async () => {
      model.updateOne.mockReturnValue(chain({ matchedCount: 0 }));
      await expect(service.update(String(new Types.ObjectId()), { title: 'X' })).rejects.toThrow(NotFoundException);
    });

    it('ставит editedInApp и меняет поля', async () => {
      current = reqDoc();
      await service.update(String(current._id), { title: '  Гайка ', qty: 5 });
      expect(setOf()).toMatchObject({ title: 'Гайка', qty: 5, editedInApp: true });
    });

    it('пустой текст очищает поле ($unset)', async () => {
      current = reqDoc();
      await service.update(String(current._id), { notes: '' });
      expect(model.updateOne.mock.calls[0][1].$unset).toHaveProperty('notes');
    });

    it('переносит плановую дату поставки отдельно от оплаченного счёта и приёмки', async () => {
      current = reqDoc({ invoiceId: new Types.ObjectId(), status: 'received', paid: true, article: 'М10', materialId: new Types.ObjectId() });
      await service.update(String(current._id), { neededBy: '2026-11-27T00:00:00+03:00' }, { role: 'manager' });
      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect(model.updateOne.mock.calls[0][1]).toEqual({ $set: { neededBy: new Date('2026-11-27T00:00:00Z'), editedInApp: true } });
      expect(stock.adoptArticle).not.toHaveBeenCalled();
      expect(stock.move).not.toHaveBeenCalled();
    });

    it('null убирает плановую дату поставки', async () => {
      current = reqDoc({ neededBy: new Date('2026-11-27T00:00:00Z') });
      await service.update(String(current._id), { neededBy: null }, { role: 'manager' });
      expect(model.updateOne.mock.calls[0][1]).toEqual({ $set: { editedInApp: true }, $unset: { neededBy: '' } });
    });

    it('priceHint: null — сумма стирается (null, а не 0)', async () => {
      current = reqDoc();
      await service.update(String(current._id), { priceHint: null as never });
      expect(setOf().priceHint).toBeNull();
    });

    it.each(['paid', 'issued', 'draft', 'другая строка принята'])('счёт %s: priceHint/qty через PATCH заявки → 400 без записи', async (status) => {
      const invId = new Types.ObjectId();
      current = reqDoc({ invoiceId: invId, status: 'ordered' });
      colls.supplyinvoices = [{ _id: invId, status: status === 'другая строка принята' ? 'draft' : status }];
      model.countDocuments.mockReturnValue(chain(status === 'другая строка принята' ? 1 : 0));
      for (const dto of [{ priceHint: 100 }, { qty: 3 }, { priceHint: null as never }]) {
        await expect(service.update(String(current._id), dto)).rejects.toMatchObject({ status: 400 });
      }
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('dropUnchanged: карточка шлёт ту же сумму и количество строки счёта — они не считаются правкой', async () => {
      current = reqDoc({ invoiceId: new Types.ObjectId(), status: 'ordered', priceHint: 120, qty: 2 });
      const out = await service.dropUnchanged(String(current._id), { priceHint: 120, qty: 2, notes: 'x' });
      expect(out).toEqual({ notes: 'x' });
      const changed = await service.dropUnchanged(String(current._id), { priceHint: 150, qty: 2 });
      expect(changed).toEqual({ priceHint: 150 });
    });

    it.each(['paid', 'issued'])('счёт %s: поставщик и наша компания через заявку → 400', async (status) => {
      const invId = new Types.ObjectId();
      current = reqDoc({ invoiceId: invId, status: 'ordered' });
      colls.supplyinvoices = [{ _id: invId, status }];
      for (const dto of [{ supplierName: 'Поставщик' }, { companyName: 'Плательщик' }]) {
        await expect(service.update(String(current._id), dto)).rejects.toMatchObject({ status: 400 });
      }
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it.each(['paid', 'issued', 'другая строка принята'])('счёт %s: нельзя переключать paid в обе стороны', async (status) => {
      const invId = new Types.ObjectId();
      colls.supplyinvoices = [{ _id: invId, status: status === 'другая строка принята' ? 'draft' : status }];
      model.countDocuments.mockReturnValue(chain(status === 'другая строка принята' ? 1 : 0));
      for (const paid of [false, true]) {
        current = reqDoc({ invoiceId: invId, status: 'ordered', paid });
        await expect(service.update(String(current._id), { statusLabel: paid ? '⚙️ В работе' : '💰 Оплачено' })).rejects.toMatchObject({ status: 400 });
      }
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    // решение 2026-11-06: реквизиты строки счёта (№, дата, поставщик, наша компания) меняются только в самом счёте — для всех ролей
    it.each(['draft', 'issued', 'paid'])('счёт %s: № счёта через заявку → 400 и для admin', async (status) => {
      const invId = new Types.ObjectId();
      current = reqDoc({ invoiceId: invId, status: 'ordered', invoiceNo: 'А-1' });
      colls.supplyinvoices = [{ _id: invId, status }];
      await expect(service.update(String(current._id), { invoiceNo: 'Б-2', reason: 'опечатка' }, { role: 'admin' })).rejects.toThrow(/в самом счёте/);
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('строку счёта нельзя вернуть в «Заказать» правкой статуса', async () => {
      current = reqDoc({ invoiceId: new Types.ObjectId(), status: 'ordered' });
      await expect(service.update(String(current._id), { statusLabel: '✅ Заказать' })).rejects.toMatchObject({ status: 400 });
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('оплаченную заявку без счёта нельзя отменить, не сняв оплату', async () => {
      current = reqDoc({ status: 'ordered', paid: true });
      await expect(service.update(String(current._id), { statusLabel: '❌ Отменено' })).rejects.toThrow(/снимите оплату/);
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('dropUnchanged: тот же статус «Оплачено» не пересылается — дата оплаты не сдвигается', async () => {
      current = reqDoc({ status: 'ordered', paid: true });
      expect(await service.dropUnchanged(String(current._id), { statusLabel: 'Оплачено', notes: 'x' })).toEqual({ notes: 'x' });
      current = reqDoc({ status: 'received', paid: true });
      expect(await service.dropUnchanged(String(current._id), { statusLabel: 'Получено' })).toEqual({});
    });
    describe('ЗЯ-1b: откат приёмки (сторно прихода)', () => {
      let audit: { log: jest.Mock };
      let svc: SupplyService;
      let invUpdate: jest.Mock;
      let moves: Array<Record<string, unknown>>;
      let st: { getItem: jest.Mock; cancelMovement: jest.Mock };
      const admin = { id: String(new Types.ObjectId()), role: 'admin', username: 'boss' };
      beforeEach(() => {
        audit = { log: jest.fn(async () => undefined) };
        invUpdate = jest.fn(async () => ({ matchedCount: 1 }));
        moves = [{ _id: new Types.ObjectId(), materialId: new Types.ObjectId(), type: 'in', delta: 10 }];
        st = { getItem: jest.fn(async () => ({ quantity: 10 })), cancelMovement: jest.fn(async () => ({})) };
        const conn = { startSession: async () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => undefined }), db: { collection: jest.fn((n: string) => ({ find: jest.fn(() => ({ toArray: async () => (n === 'stockmovements' ? moves : []) })), updateOne: invUpdate })) } };
        svc = new SupplyService(conn as never, model as never, st as never, { safe: async () => true } as never, { recheck: async () => undefined } as never, counters as never, undefined, undefined, audit as never, undefined, flagsOn as never);
        jest.spyOn(svc, 'get').mockResolvedValue({ id: 'x' } as never);
        current = reqDoc({ status: 'received', receivedQty: 10, receivedTo: 'stock', unit: 'шт', invoiceId: new Types.ObjectId() });
      });

      it('dryRun: план с warnings, ничего не меняется', async () => {
        const r = await svc.rollbackReceipt(String(current!._id), {}, admin, true) as { canProceed: boolean; warnings: string[] };
        expect(r.canProceed).toBe(true);
        expect(r.warnings.join(' ')).toMatch(/Приход 10 шт/);
        expect(st.cancelMovement).not.toHaveBeenCalled();
        expect(model.updateOne).not.toHaveBeenCalled();
        expect(audit.log).not.toHaveBeenCalled();
      });

      it('admin с причиной: приход отменён, received* сброшены, граница счёта снята, журнал', async () => {
        await svc.rollbackReceipt(String(current!._id), { confirm: true, reason: 'принято по ошибке' }, admin);
        expect(st.cancelMovement).toHaveBeenCalledWith(String(moves[0]._id), admin.id, expect.any(Object));
        const u = model.updateOne.mock.calls[0][1];
        expect(u.$set.status).toBe('ordered');
        expect(Object.keys(u.$unset)).toEqual(expect.arrayContaining(['receivedQty', 'receivedAt', 'receivedTo', 'receiveUid']));
        expect(invUpdate.mock.calls[0][1].$unset).toHaveProperty('receiptBoundaryAt');
        expect(audit.log.mock.calls[0][0]).toMatchObject({ action: 'admin.override', details: { meta: { rule: 'supply.receipt_rollback', reason: 'принято по ошибке' } } });
      });

      it('без причины → 400, приход не тронут', async () => {
        await expect(svc.rollbackReceipt(String(current!._id), { confirm: true }, admin)).rejects.toMatchObject({ status: 400 });
        expect(st.cancelMovement).not.toHaveBeenCalled();
        expect(audit.log).not.toHaveBeenCalled();
      });

      it('менеджер → 403, склад не тронут', async () => {
        await expect(svc.rollbackReceipt(String(current!._id), { confirm: true, reason: 'хочу' }, { role: 'manager' })).rejects.toMatchObject({ status: 403 });
        expect(st.cancelMovement).not.toHaveBeenCalled();
      });

      it('остатка не хватает → блок (409), dryRun показывает canProceed=false', async () => {
        st.getItem.mockResolvedValue({ quantity: 4 });
        const plan = await svc.rollbackReceipt(String(current!._id), {}, admin, true) as { canProceed: boolean; blockers: string[] };
        expect(plan.canProceed).toBe(false);
        expect(plan.blockers[0]).toMatch(/Остатка не хватает/);
        await expect(svc.rollbackReceipt(String(current!._id), { confirm: true, reason: 'ошибка' }, admin)).rejects.toMatchObject({ status: 409 });
        expect(st.cancelMovement).not.toHaveBeenCalled();
        expect(model.updateOne).not.toHaveBeenCalled();
      });

      it('заявка не принята → 400', async () => {
        current = reqDoc({ status: 'ordered' });
        await expect(svc.rollbackReceipt(String(current._id), { confirm: true, reason: 'ошибка' }, admin)).rejects.toMatchObject({ status: 400 });
      });
    });

    it('выставленный счёт: сохранение неизменного paid не блокирует примечание', async () => {
      const invId = new Types.ObjectId();
      current = reqDoc({ invoiceId: invId, status: 'ordered', paid: false });
      colls.supplyinvoices = [{ _id: invId, status: 'issued' }];
      await service.update(String(current._id), { statusLabel: '⚙️ В работе', notes: 'ок' });
      expect(setOf()).toMatchObject({ paid: false, notes: 'ок' });
    });

    it('заявка без счёта: цену и количество по-прежнему можно менять', async () => {
      current = reqDoc();
      await service.update(String(current._id), { priceHint: 100, qty: 5 });
      expect(setOf().priceHint).toBe(100);
      expect(setOf().qty).toBe(5);
    });

    it('«Получено» через правку запрещено, если ещё не получена', async () => {
      current = reqDoc({ status: 'ordered' });
      await expect(service.update(String(current._id), { statusLabel: '☑️ Получено' })).rejects.toThrow(/Принять/);
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('уже полученная заявка может сохранять статус «Получено»', async () => {
      current = reqDoc({ status: 'received' });
      await service.update(String(current._id), { statusLabel: '☑️ Получено', notes: 'ок' });
      expect(model.updateOne).toHaveBeenCalledTimes(1);
    });

    it('снятие оплаты убирает paidAt', async () => {
      current = reqDoc({ status: 'ordered', paid: true });
      await service.update(String(current._id), { statusLabel: '⚙️ В работе' });
      expect(setOf()).toMatchObject({ status: 'ordered', paid: false });
      expect(model.updateOne.mock.calls[0][1].$unset).toHaveProperty('paidAt');
    });

    it('оплата ставит paid и paidAt', async () => {
      current = reqDoc({ status: 'requested' });
      await service.update(String(current._id), { statusLabel: '💰 Оплачено' });
      expect(setOf()).toMatchObject({ status: 'ordered', paid: true });
      expect(setOf().paidAt).toBeInstanceOf(Date);
    });

    it('invoiceDate: пустая строка очищает дату', async () => {
      current = reqDoc();
      await service.update(String(current._id), { invoiceDate: '' });
      expect(model.updateOne.mock.calls[0][1].$unset).toHaveProperty('invoiceDate');
    });

    it('замена фото пишется отдельным запросом с strict:false', async () => {
      const pid = new Types.ObjectId();
      colls.photos = [{ _id: pid }];
      current = reqDoc();
      await service.update(String(current._id), { photoIds: [String(pid)] });
      const photoCall = model.updateOne.mock.calls.find((c) => c[1].$set?.photoIds);
      expect(photoCall?.[2]).toEqual({ strict: false, session: expect.any(Object) });
    });
  });

  describe('HARDEN-1 п.3', () => {
    it.each([null, new Types.ObjectId()])('C335: правка статуса не снимает прямую приёмку (счёт %s)', async invoiceId => {
      current = reqDoc({ status: 'received', receivedQty: 10, receivedTo: 'direct', invoiceId });
      await expect(service.update(String(current._id), { statusLabel: 'В работе' })).rejects.toThrow('Откатить приёмку');
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('C335: прямая приёмка между открытием формы и транзакцией сохраняется', async () => {
      current = reqDoc({ status: 'received', receivedTo: 'direct' });
      model.findById.mockReturnValueOnce(chain({ ...current, status: 'requested', receivedTo: undefined }));
      await expect(service.update(String(current._id), { statusLabel: 'В работе' })).rejects.toThrow('Откатить приёмку');
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('update: статус «Получено» не откатывается правкой статуса', async () => {
      current = reqDoc({ status: 'received' });
      colls.stockmovements = [{ type: 'in' }]; // активный приход
      await expect(service.update(String(current._id), { statusLabel: '⚙️ В работе' } as never)).rejects.toThrow('Сначала отмените приход в Движениях');
      expect(model.updateOne).not.toHaveBeenCalled();
    });
    it('update: приход отменён — статус меняется, поля приёма сбрасываются', async () => {
      current = reqDoc({ status: 'received', receivedQty: 10 });
      await service.update(String(current._id), { statusLabel: '⚙️ В работе' } as never);
      expect(model.updateOne.mock.calls[0][1].$unset).toMatchObject({ receivedQty: '', receivedAt: '', receivedTo: '', receiveUid: '' });
    });
    it('receive partial: повтор того же clientUid не меняет заявку и не делает второй приход', async () => {
      const command = { qty: 3, partial: true, clientUid: 'p1' };
      current = reqDoc({ materialId: new Types.ObjectId(), qty: 2, receivedQty: 3, receiveUid: 'p1',
        privateReceiveReplay: receiptEvidence('worker', command, 3) });
      colls.stockmovements = [{ documentRef: 'SupplyRequest:' + String(current._id) }];
      await service.receive(String(current._id), command, 'worker');
      await expect(service.receive(String(current._id), { ...command, qty: 2 }, 'worker')).rejects.toThrow(ConflictException);
      await expect(service.receive(String(current._id), command, 'other')).rejects.toThrow(ConflictException);
      expect(stock.move).not.toHaveBeenCalled();
      expect(model.updateOne).not.toHaveBeenCalled();
    });
    it('receive: параллельный приход (заявка стала received между чтением и записью) → 409', async () => {
      current = reqDoc({ materialId: new Types.ObjectId() });
      model.updateOne.mockReturnValue(chain({ matchedCount: 0 }));
      await expect(service.receive(String(current._id), {})).rejects.toBeInstanceOf(ConflictException);
      expect(model.updateOne.mock.calls[0][0]).toMatchObject({ status: 'requested', invoiceId: null, qty: current.qty });
    });
  });

  describe('remove / restore', () => {
    it('remove: мягкое удаление с editedInApp', async () => {
      current = reqDoc({});
      const id = String(current._id);
      await expect(service.remove(id)).resolves.toEqual({ id, deleted: true });
      expect(setOf().deletedAt).toBeInstanceOf(Date);
      expect(setOf().editedInApp).toBe(true);
    });

    it('remove: привязка к счёту или оплата после открытия списка защищена условием записи', async () => {
      current = reqDoc({});
      model.updateOne.mockReturnValue(chain({ matchedCount: 0 }));
      await expect(service.remove(String(current._id))).rejects.toBeInstanceOf(ConflictException);
      expect(model.updateOne.mock.calls[0][0]).toMatchObject({ invoiceId: null, paid: { $ne: true }, deletedAt: null });
    });

    it('remove: заявка в счёте или оплаченная → 400 без записи (аудит 2026-11-06 №3)', async () => {
      for (const extra of [{ invoiceId: new Types.ObjectId() }, { paid: true }]) {
        current = reqDoc(extra);
        await expect(service.remove(String(current._id))).rejects.toMatchObject({ status: 400 });
      }
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('remove несуществующей → NotFound', async () => {
      model.updateOne.mockReturnValue(chain({ matchedCount: 0 }));
      await expect(service.remove(String(new Types.ObjectId()))).rejects.toThrow(NotFoundException);
    });

    it('remove: мусорный id → BadRequest', async () => {
      await expect(service.remove('x')).rejects.toThrow(BadRequestException);
    });

    it('restore обнуляет deletedAt и возвращает заявку', async () => {
      const id = new Types.ObjectId();
      current = reqDoc({ _id: id });
      const res = await service.restore(String(id));
      expect(setOf()).toEqual({ deletedAt: null, editedInApp: true });
      expect(res.id).toBe(String(id));
    });

    it('restore не из корзины → NotFound', async () => {
      model.updateOne.mockReturnValue(chain({ matchedCount: 0 }));
      await expect(service.restore(String(new Types.ObjectId()))).rejects.toThrow('Заявки нет в корзине');
    });
  });

  describe('get / list', () => {
    it('get несуществующей → NotFound', async () => {
      await expect(service.get(String(new Types.ObjectId()))).rejects.toThrow(NotFoundException);
    });

    it('get: подписи статуса и приоритета, названия поставщика и компании', async () => {
      const sup = new Types.ObjectId(), own = new Types.ObjectId();
      colls.organizations = [{ _id: sup, name: 'ООО Метиз' }, { _id: own, name: 'Наша', shortName: 'НК' }];
      current = reqDoc({ status: 'ordered', paid: true, priority: 'urgent', supplierId: sup, companyId: own, sheetExtra: { invoiceType: 'УПД' } });
      const r = await service.get(String(current._id));
      expect(r).toMatchObject({ statusLabel: '💰 Оплачено', priorityLabel: 'Срочно', invoiceType: 'УПД', photos: [], photo: null, materialPhoto: null });
      expect(r.id).toBe(String(current._id));
    });

    it('карточка и список скрывают поля повтора приёмки, не меняя исходную заявку', async () => {
      const evidence = receiptEvidence('worker', { qty: 10, clientUid: 'r1' }, 10);
      const row = Object.freeze(reqDoc({ status: 'received', receiveUid: 'r1', privateReceiveReplay: evidence }));
      current = row;
      model.find.mockReturnValue(chain([row]));
      const card = await service.get(String(row._id));
      const list = await service.list();
      expect(list.items).toHaveLength(1);
      for (const result of [card, list.items[0]]) {
        expect(result).toMatchObject({ id: String(row._id), title: 'Болт М10', qty: 10, status: 'received' });
        expect(result).not.toHaveProperty('receiveUid');
        expect(result).not.toHaveProperty('privateReceiveReplay');
      }
      expect(row).toMatchObject({ receiveUid: 'r1', privateReceiveReplay: evidence });
    });

    it('list: форма ответа {items,total,page,limit,sum,counts}', async () => {
      model.find.mockReturnValue(chain([reqDoc()]));
      model.countDocuments.mockReturnValue(chain(7));
      model.aggregate
        .mockReturnValueOnce(chain([{ _id: null, sum: 1234 }]))
        .mockReturnValueOnce(chain([
          { _id: { s: 'requested', p: false }, n: 3 },
          { _id: { s: 'ordered', p: true }, n: 2 },
          { _id: { s: 'ordered', p: false }, n: 1 },
        ]));
      const r = await service.list({ page: 2, limit: 5 });
      expect(r).toMatchObject({ total: 7, page: 2, limit: 5, sum: 1234 });
      expect(r.items).toHaveLength(1);
      expect(r.counts).toEqual({ all: 6, requested: 3, paid: 2, ordered: 1 });
    });

    it('list: по умолчанию лимит 1000, нет суммы → 0', async () => {
      const r = await service.list();
      expect(r).toMatchObject({ page: 1, limit: 1000, sum: 0, counts: { all: 0 } });
    });

    it('list: корзина и обычный режим', async () => {
      await service.list({});
      expect(model.find.mock.calls[0][0].deletedAt).toBeNull();
      await service.list({ deleted: '1' });
      expect(model.find.mock.calls[1][0].deletedAt).toEqual({ $ne: null });
    });

    it('list: статусы через запятую; «paid» и «ordered» различаются', async () => {
      await service.list({ status: 'paid,ordered,cancelled' });
      const f = model.find.mock.calls[0][0];
      expect(f.$and[0].$or).toEqual([
        { status: 'ordered', paid: true },
        { status: 'ordered', paid: { $ne: true } },
        { status: 'cancelled' },
      ]);
    });

    it('list: счётчики считаются без фильтра по статусу', async () => {
      await service.list({ status: 'paid' });
      const countsMatch = model.aggregate.mock.calls[1][0][0].$match;
      expect(countsMatch.$and).toBeUndefined();
    });

    it('list: период по requestDate', async () => {
      await service.list({ from: '2026-01-01', to: '2026-01-31' });
      const f = model.find.mock.calls[0][0];
      expect(f.requestDate.$gte).toEqual(new Date(Date.UTC(2026, 0, 1)));
      expect(f.requestDate.$lt).toEqual(new Date(Date.UTC(2026, 1, 1)));
    });

    it('list: поиск — каждое слово отдельным условием И', async () => {
      await service.list({ search: 'болт м10' });
      const f = model.find.mock.calls[0][0];
      expect(f.$and).toHaveLength(2);
      expect(f.$and[0].$or.length).toBeGreaterThanOrEqual(7);
    });

    it('list: поиск по номеру добавляет условие num', async () => {
      await service.list({ search: '№42' });
      const or = model.find.mock.calls[0][0].$and[0].$or as Array<Record<string, unknown>>;
      expect(or).toContainEqual({ num: 42 });
    });

    it('list: сортировка по умолчанию -requestDate, запасной порядок по num и _id', async () => {
      await service.list({});
      const sortArg = (model.find.mock.results[0].value as ReturnType<typeof chain>).sort.mock.calls[0][0];
      expect(Object.keys(sortArg)).toEqual(['requestDate', 'num', '_id']);
      expect(sortArg.requestDate).toBe(-1);
    });

    it('list: сортировка разрешает диск (Mongo 4.4: «Ждём поставку» падала на лимите памяти сортировки)', async () => {
      await service.list({ status: 'ordered,paid', limit: '500' });
      expect((model.find.mock.results[0].value as ReturnType<typeof chain>).allowDiskUse).toHaveBeenCalledWith(true);
    });

    it('list: нельзя сортировать по постороннему полю', async () => {
      await expect(service.list({ sort: 'secret' })).rejects.toThrow(BadRequestException);
    });

    it('list: needsFill исключает отменённые и ищет наши компании', async () => {
      colls.organizations = [{ _id: new Types.ObjectId(), isOurCompany: true }];
      await service.list({ needsFill: '1' });
      const f = model.find.mock.calls[0][0];
      expect(f.$and).toContainEqual({ status: { $ne: 'cancelled' } });
    });
  });

  describe('receive', () => {
    it('мусорный id → BadRequest', async () => {
      await expect(service.receive('x', {})).rejects.toThrow(BadRequestException);
    });

    it('заявка не найдена → NotFound', async () => {
      await expect(service.receive(String(new Types.ObjectId()), {})).rejects.toThrow(NotFoundException);
    });

    it('уже получена → Conflict', async () => {
      current = reqDoc({ status: 'received' });
      await expect(service.receive(String(current._id), {})).rejects.toThrow(ConflictException);
    });

    it('повтор с тем же clientUid идемпотентен — возвращает заявку', async () => {
      const command = { clientUid: 'r1' };
      current = reqDoc({ status: 'received', receiveUid: 'r1', privateReceiveReplay: receiptEvidence('worker', command, 10) });
      colls.stockmovements = [{ documentRef: 'SupplyRequest:' + String(current._id) }];
      const res = await service.receive(String(current._id), command, 'worker');
      expect(res.id).toBe(String(current._id));
      expect(stock.move).not.toHaveBeenCalled();
    });

    it('точный повтор складской приёмки скрывает квитанцию, изменённый не пишет движение', async () => {
      const actor = { userId: 'worker', userName: 'Кладовщик', ipAddress: '127.0.0.1' };
      const command = { qty: 10, toStock: true, clientUid: 'r1' };
      const evidence = receiptEvidence(actor.userId, command, 10);
      const row = Object.freeze(reqDoc({ status: 'received', receivedTo: 'stock', receiveUid: 'r1', privateReceiveReplay: evidence }));
      current = row;
      colls.stockmovements = [{ documentRef: 'SupplyRequest:' + String(row._id) }];
      const id = String(row._id);
      const replay = await service.receive(id, command, actor.userId, null, actor);
      expect(replay).toMatchObject({ id, qty: 10, status: 'received' });
      expect(replay).not.toHaveProperty('receiveUid');
      expect(replay).not.toHaveProperty('privateReceiveReplay');
      await expect(service.receive(id, { ...command, qty: 9 }, actor.userId, null, actor)).rejects.toThrow(ConflictException);
      expect(stock.move).not.toHaveBeenCalled();
      expect(model.updateOne).not.toHaveBeenCalled();
      expect(row).toMatchObject({ receiveUid: 'r1', privateReceiveReplay: evidence });
    });

    it('нулевое количество → BadRequest', async () => {
      current = reqDoc({ qty: 0 });
      await expect(service.receive(String(current._id), {})).rejects.toThrow('Укажите количество');
    });

    it('приход на склад по материалу заявки + статус received', async () => {
      const mid = new Types.ObjectId();
      current = reqDoc({ materialId: mid, num: 9 });
      await service.receive(String(current._id), { clientUid: 'r2' }, 'user1');
      expect(stock.receiveWithItem).not.toHaveBeenCalled();
      expect(stock.move).toHaveBeenCalledWith(String(mid), expect.objectContaining({ type: 'in', qty: 10, documentRef: `SupplyRequest:${current._id}`, clientUid: 'r2' }), 'user1', expect.any(Function), 'receipt');
      expect(setOf()).toMatchObject({ status: 'received', receivedQty: 10, receivedTo: 'stock', costCenter: 'workshop', receiveUid: 'r2', editedInApp: true });
    });

    it('нет материала — заводит позицию склада по наименованию', async () => {
      current = reqDoc({ unit: 'шт', article: 'A-7' });
      await service.receive(String(current._id), { qty: 4 });
      expect(stock.receiveWithItem).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Болт М10', unit: 'шт', article: 'A-7' }),
        expect.objectContaining({ qty: 4, type: 'in' }), undefined, expect.any(Function), null,
      );
      expect(stock.move).not.toHaveBeenCalled();
      expect(setOf().materialId).toBeInstanceOf(Types.ObjectId);
      expect(stock.adoptArticle).toHaveBeenCalled();
    });

    it('dto.materialId (валидный) главнее материала заявки; мусорный — игнорируется', async () => {
      const mid = new Types.ObjectId(), other = String(new Types.ObjectId());
      current = reqDoc({ materialId: mid });
      await service.receive(String(current._id), { materialId: other });
      expect(stock.move).toHaveBeenLastCalledWith(other, expect.objectContaining({ type: 'in' }), undefined, expect.any(Function), 'receipt');
      expect(setOf().materialId).toEqual(new Types.ObjectId(other));
      current = reqDoc({ materialId: mid });
      await service.receive(String(current._id), { materialId: 'мусор' });
      expect(stock.move).toHaveBeenLastCalledWith(String(mid), expect.anything(), undefined, expect.any(Function), 'receipt');
    });

    it('нет материала и нет наименования → BadRequest', async () => {
      current = reqDoc({ title: '  ' });
      await expect(service.receive(String(current._id), {})).rejects.toThrow('У заявки нет наименования');
    });

    it('центр затрат: по умолчанию workshop, с заказом — order, явный важнее', async () => {
      const mid = new Types.ObjectId();
      current = reqDoc({ materialId: mid, salesOrderId: new Types.ObjectId() });
      await service.receive(String(current._id), {});
      expect(setOf(0).costCenter).toBe('order');
      current = reqDoc({ materialId: mid });
      await service.receive(String(current._id), { costCenter: 'office', costObject: ' Склад 2 ' });
      expect(setOf(1)).toMatchObject({ costCenter: 'office', costObject: 'Склад 2' });
    });

    it('toStock=false — без прихода на склад, пометка direct', async () => {
      current = reqDoc();
      await service.receive(String(current._id), { toStock: false });
      expect(stock.move).not.toHaveBeenCalled();
      expect(stock.receiveWithItem).not.toHaveBeenCalled();
      expect(setOf()).toMatchObject({ status: 'received', receivedTo: 'direct', receivedQty: 10 });
    });

    it.each([2, 12])('разовый приход %s из 10 фиксирует фактическое расхождение', async qty => {
      current = reqDoc({ materialId: new Types.ObjectId() });
      await service.receive(String(current._id), { qty });
      expect(setOf()).toMatchObject({ status: 'received', receivedTo: 'stock', receivedQty: qty });
    });

    it.each([{ qty: 2 }, { qty: 2, partial: true }, { qty: 12 }])('C335: прямой приём только целой строки %j', async dto => {
      current = reqDoc();
      await expect(service.receive(String(current._id), { ...dto, toStock: false })).rejects.toThrow(ConflictException);
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('C335: прямой приём не затирает складской приход старой заявки без полученного количества', async () => {
      current = reqDoc();
      colls.stockmovements = [{ type: 'in', documentRef: 'SupplyRequest:' + String(current._id) }];
      await expect(service.receive(String(current._id), { toStock: false })).rejects.toThrow('складской приход');
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('C335: остаток после небольшой дробной поставки сохраняется до последней части', async () => {
      current = reqDoc({ materialId: new Types.ObjectId(), qty: 1 });
      const id = String(current._id);
      await service.receive(id, { qty: 0.0004, partial: true });
      expect(setOf()).toMatchObject({ qty: 0.9996, receivedQty: 0.0004 });
      current = { ...current, ...setOf() };
      await expect(service.receive(id, { qty: 1 })).rejects.toThrow(ConflictException);
      await service.receive(id, { qty: 0.9996 });
      expect(setOf(1)).toMatchObject({ status: 'received', receivedQty: 1 });
    });

    it.each([{ qty: 10, partial: true }, { qty: 10 }, { qty: 6, toStock: false }])('C335: после прихода 4 из 10 нельзя принять %j', async dto => {
      current = reqDoc({ materialId: new Types.ObjectId(), qty: 6, receivedQty: 4 });
      await expect(service.receive(String(current._id), dto)).rejects.toThrow(ConflictException);
      expect(stock.move).not.toHaveBeenCalled();
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('C335: первая часть не может превышать количество, остаток закрывается без нового флага', async () => {
      current = reqDoc({ materialId: new Types.ObjectId() });
      const id = String(current._id);
      await expect(service.receive(id, { qty: 11, partial: true })).rejects.toThrow(ConflictException);
      await service.receive(id, { qty: 4, partial: true });
      expect(setOf()).toMatchObject({ qty: 6, receivedQty: 4, receiptOrderedQty: 10 });
      current = { ...current, ...setOf() };
      await service.receive(id, {});
      expect(setOf(1)).toMatchObject({ status: 'received', receivedQty: 10, receiptOrderedQty: 10 });
      expect(stock.move).toHaveBeenCalledTimes(2);
    });

    it.each(['first', 'second'])('C335: повтор давней части больше остатка требует того же автора и количества движения (последняя %s)', async receiveUid => {
      current = reqDoc({ materialId: new Types.ObjectId(), qty: 1, receivedQty: 9, receiveUid });
      colls.stockmovements = [{ createdBy: 'worker', qty: 7 }];
      const command = { qty: 7, partial: true, clientUid: 'first' };
      const id = String(current._id);
      await service.receive(id, command, 'worker');
      await expect(service.receive(id, command, 'other')).rejects.toThrow(ConflictException);
      await expect(service.receive(id, { ...command, qty: 1 }, 'worker')).rejects.toThrow(ConflictException);
      expect(stock.move).not.toHaveBeenCalled();
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it.each([true, false])('C335: повтор приёмки строки счёта на склад=%s сверяет автора и команду', async toStock => {
      current = reqDoc({ invoiceId: new Types.ObjectId(), materialId: new Types.ObjectId(), status: 'ordered' });
      const id = String(current._id), command = { toStock, clientUid: 'line', qty: 10 };
      colls.supplyinvoices = [{ _id: current.invoiceId, status: 'issued' }];
      await service.receive(id, command, 'worker');
      current = { ...current, ...setOf() };
      if (toStock) colls.stockmovements = [{ documentRef: 'SupplyRequest:' + id }];
      await service.receive(id, command, 'worker');
      await expect(service.receive(id, { ...command, qty: 9 }, 'worker')).rejects.toThrow(ConflictException);
      await expect(service.receive(id, command, 'other')).rejects.toThrow(ConflictException);
      expect(stock.move).toHaveBeenCalledTimes(toStock ? 1 : 0);
      expect(model.updateOne).toHaveBeenCalledTimes(1);
    });

    it('частичный приход: заявка остаётся открытой на остаток', async () => {
      const mid = new Types.ObjectId();
      current = reqDoc({ materialId: mid, qty: 10, receivedQty: 2 });
      await service.receive(String(current._id), { qty: 3, partial: true });
      expect(stock.move).toHaveBeenCalledWith(String(mid), expect.objectContaining({ qty: 3, note: expect.stringContaining('(часть)') }), undefined, expect.any(Function), 'receipt');
      const set = setOf();
      expect(set).toMatchObject({ qty: 7, receivedQty: 5 });
      expect(set).not.toHaveProperty('status');
    });

    it('partial при qty равном остатку — полный приход', async () => {
      current = reqDoc({ materialId: new Types.ObjectId(), qty: 10 });
      await service.receive(String(current._id), { qty: 10, partial: true });
      expect(setOf().status).toBe('received');
    });
  });
});
