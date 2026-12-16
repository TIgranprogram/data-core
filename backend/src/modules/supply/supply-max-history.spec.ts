import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { legalHash } from '../../common/legal/legal-utils';
import { exclusion } from './supply-import-action.rules';
import { businessKey, invoiceSnapshot } from './supply-imports-match';
import { addQueue, importPage, newImportViews } from './supply-imports-views';
import { SupplyImportsService } from './supply-imports.service';
import * as registry from './supply-imports-read';
import { SupplyInvoicePaymentsService } from './supply-invoice-payments.service';
import { assertOperational, historyAllowed, MAX_HISTORY_LOCK, prepareMaxHistory } from './supply-max-history';
import {
  moveSupplyRequestsToOrder, reassignSupplyCategory, reassignSupplySupplier, reassignSupplyUnit, renameSupplyColor,
  renameSupplyLabel, renameSupplyOrderLabel, renameSupplyRequestedBy,
} from './supply-writes';

const companyId = String(new Types.ObjectId()), supplierId = String(new Types.ObjectId());
const invoice = { _id: new Types.ObjectId(), no: 'М-1', date: new Date('2026-11-16'), amount: 100,
  vatMode: 'none', supplierId, payerCompanyId: companyId, status: 'draft', version: 1 };
const id = String(invoice._id);
const line = { _id: new Types.ObjectId(), title: 'Заглушка', companyId, supplierId, materialId: 'А', unit: 'шт',
  qty: 2, priceHint: 100, status: 'ordered', invoiceId: invoice._id, paid: false };
const cards = new Map([['А', { name: line.title }]]);
const sourceId = 'c'.repeat(64), sha256 = 'a'.repeat(64);
const actor = { id: String(new Types.ObjectId()), username: 'admin', role: 'admin' };
const dto = { version: 'b'.repeat(64), confirmHistory: true, basis: 'Проверен акт' };

function linked(source = 'MAX', maxHistory = false, confirmed = true) {
  const views = newImportViews();
  const input = { source, sourceId, sha256, group: 'Учебная группа', kind: 'incoming-invoice' as const, companyId, supplierId,
    number: invoice.no, date: '2026-11-16', amount: 100, currency: 'RUB', vatMode: 'none',
    lines: [{ title: line.title, quantity: line.qty, unit: line.unit, price: 50, amount: 100 }] };
  const header = { ...invoice, maxHistory };
  const current = invoiceSnapshot(header, [line], cards, [], 'А', 'Б');
  addQueue(views, [{ _id: new Types.ObjectId(), input, sourceKey: legalHash([source, sourceId]), businessKey: businessKey(input),
    invoiceId: confirmed ? invoice._id : undefined, history: [], createdAt: new Date() }], [header], new Map([[id, current]]),
  new Map([[companyId, 'А']]), new Map([[supplierId, 'Б']]), true, new Map(), true);
  return views;
}

describe('C284 — сверка оплаты и получения в прошлом', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('пишет отметки и журнал одной сессией, отличает точный повтор от новой команды', async () => {
    const views = linked();
    const session = { withTransaction: async (run: () => Promise<object>) => run(), endSession: jest.fn() };
    const counter = { updateOne: jest.fn() };
    const db = { startSession: async () => session, db: { collection: (name: string) => {
      if (name !== 'counters') throw new Error('Посторонняя коллекция ' + name);
      return counter;
    } } };
    const update = () => jest.fn().mockReturnValue({ exec: async () => ({ matchedCount: 1 }) });
    const invoices = { updateOne: update(), exists: jest.fn() };
    const requests = { updateMany: update() };
    const queue = { updateOne: update() };
    const service = new SupplyImportsService(db as never, queue as never, invoices as never, requests as never);
    jest.spyOn(registry, 'readImports').mockResolvedValue(views);
    views.all[0].canConfirmHistory = true;
    const command = { ...dto, version: views.all[0].version };
    await expect(service.confirmHistory(id, dto, actor, null)).rejects.toThrow(ConflictException);
    expect(invoices.updateOne).not.toHaveBeenCalled();
    await expect(service.confirmHistory(id, command, actor, null)).resolves.toEqual({ id, maxHistory: true, repeated: false });
    const [, header, options] = invoices.updateOne.mock.calls[0];
    expect(options.session).toBe(session);
    const { maxHistoryDigest, ...mark } = header.$set;
    expect(mark).toEqual({ maxHistory: true, maxHistoryAt: expect.any(Date), maxHistoryBy: new Types.ObjectId(actor.id),
      maxHistoryBasis: command.basis });
    expect(requests.updateMany).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: invoice._id, _id: { $in: [line._id] } }),
      { $set: { ...mark, editedInApp: true } }, { session });
    expect(queue.updateOne).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: invoice._id, 'input.source': 'MAX' }),
      { $push: { history: expect.objectContaining({ actor: actor.id, basis: command.basis, date: mark.maxHistoryAt }) } }, { session });
    views.all[0].maxHistory = true;
    views.all[0].canConfirmHistory = false;
    invoices.exists.mockImplementation(filter => ({ session: async () => filter.maxHistoryDigest === maxHistoryDigest }));
    await expect(service.confirmHistory(id, command, actor, null)).resolves.toMatchObject({ repeated: true });
    await expect(service.confirmHistory(id, { ...command, basis: 'Другой акт' }, actor, null)).rejects.toThrow(ConflictException);
    expect(invoices.updateOne).toHaveBeenCalledTimes(1);
    expect(requests.updateMany).toHaveBeenCalledTimes(1);
    expect(queue.updateOne).toHaveBeenCalledTimes(1);
  });

  it('проверяет статус счёта, факт оплаты, исходные реквизиты строки и следы приёмки', () => {
    expect(historyAllowed(invoice, [line], [])).toBe(true);
    expect(historyAllowed({ ...invoice, status: 'issued' }, [line], [])).toBe(true);
    for (const patch of [{ status: 'paid' }, { status: 'cancelled' }, { no: ' ' }, { orderInWork: true },
      { maxHistory: true }, { paidAmount: 1 }, { sourcePaidAmount: 1 }, { paymentSnapshot: {} }, { paidAt: new Date() },
      { paymentAdjustments: [{}] }, { receiptBoundaryAt: new Date() }, { undatedPaymentEvidence: { state: 'revoked' } }]) {
      expect(historyAllowed({ ...invoice, ...patch }, [line], [])).toBe(false);
    }
    for (const patch of [{ status: 'received' }, { status: 'cancelled' }, { orderInWork: true }, { paid: true },
      { invoiceNo: 'М-2' }, { invoiceDate: new Date(0) }, { receivedQty: 1 }, { receivedTo: 'direct' }, { receiptOrderedQty: 2 }]) {
      expect(historyAllowed(invoice, [line, { ...line, ...patch }], [])).toBe(false);
    }
    expect(historyAllowed(invoice, [line], [{ state: 'voided' }])).toBe(false);
    expect(historyAllowed(invoice, [], [])).toBe(false);
  });

  it('предлагает действие только для сверенного MAX, повторно проверяет движения и учитывает версию источника', async () => {
    const prepare = async (views: ReturnType<typeof linked>, moves: object[] = []) => {
      const db = { db: { collection: () => ({ find: (_filter: unknown, options: { collation: object }) => {
        expect(options.collation).toMatchObject({ strength: 2 });
        return { toArray: async () => moves };
      } }) } };
      await prepareMaxHistory(db as never, views, new Set([id]));
      return views.all[0]?.canConfirmHistory;
    };
    const first = linked();
    const prev = first.all[0].version;
    expect(await prepare(first)).toBe(true);
    expect(first.all[0].version).not.toBe(prev);
    expect(await prepare(linked('OTHER'))).toBeFalsy();
    expect(await prepare(linked('MAX', false, false))).toBeFalsy();
    expect(await prepare(linked(), [{ documentRef: 'SupplyRequest:' + line._id }])).toBeFalsy();
    expect(await prepare(linked(), [{ documentRef: ('SupplyRequest:' + line._id).toUpperCase() }])).toBeFalsy();
    const conflict = linked();
    conflict.review.push({ ...conflict.log[0], reason: 'Проверить оригинал' });
    expect(await prepare(conflict)).toBeFalsy();
  });

  it('сохраняет историю, не увеличивает суммы оплаты и прихода, исключает выбор и открытый долг', () => {
    const views = linked('MAX', true);
    const row = views.all[0];
    expect(row).toMatchObject({ maxHistory: true, status: 'draft', paidAmount: 0, balance: 0, payment: 'historical',
      receipt: 'historical', receivedQty: 0, remainingQty: 0 });
    expect(importPage(views, { selection: '1' })).toMatchObject({ items: [], total: 0 });
    expect(importPage(views, { payment: 'historical', receipt: 'historical' }).total).toBe(1);
    expect(importPage(views, { payment: 'unpaid' }).total).toBe(0);
    for (const action of ['stock', 'payment', 'direct', 'cancel'] as const) {
      expect(exclusion({ action }, { id, version: row.version }, row)).toBe(MAX_HISTORY_LOCK);
    }
    const payments = new SupplyInvoicePaymentsService(null!, null!, null!, null!, null!);
    expect(payments.summary({ ...invoice, maxHistory: true }, [line])).toMatchObject({
      paymentState: 'historical', sourceBalance: 0, balanceDue: 0, paidAmount: 0, financialLocked: true,
    });
    expect(payments.summary(invoice, [line])).toMatchObject({ paymentState: 'unpaid', balanceDue: 100 });
  });

  it('блокирует подтверждение без полных прав до чтения и запрещает правки после фиксации', async () => {
    const service = new SupplyImportsService(null!, null!, null!, null!);
    await expect(service.confirmHistory(id, dto, { ...actor, role: 'manager' }, null)).rejects.toThrow(ForbiddenException);
    await expect(service.confirmHistory(id, dto, actor, {} as never)).rejects.toThrow(ForbiddenException);
    await expect(service.confirmHistory(id, dto, { ...actor, keyScope: {} as never }, null)).rejects.toThrow(ForbiddenException);
    expect(() => assertOperational({ maxHistory: true })).toThrow(ConflictException);
    expect(() => assertOperational(invoice)).not.toThrow();
  });

  it('исключает сверенные строки из восьми каскадных операций справочников и договоров', async () => {
    const updateMany = jest.fn();
    const db = { collection: () => ({ updateMany }) } as never;
    await reassignSupplyUnit(db, ['шт'], 'шт.');
    await reassignSupplyCategory(db, '1', '2');
    await renameSupplyColor(db, 'А', 'Б');
    await renameSupplyLabel(db, 'title', 'А', 'Б');
    await renameSupplyRequestedBy(db, ['А'], 'Б');
    await reassignSupplySupplier(db, [line._id], 'А', 'Б', null!);
    await renameSupplyOrderLabel(db, [line._id], 'Б', null!);
    await moveSupplyRequestsToOrder(db, line._id, 'Б', null!);
    expect(updateMany).toHaveBeenCalledTimes(8);
    for (const [where] of updateMany.mock.calls) expect(where.maxHistory).toEqual({ $ne: true });
  });
});
