import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { validateSync } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { assertOrderedTransfer, attachDraftCommand } from './basket-ordered-attach';
import { currentBasketOrderPackets } from './basket-order-origin';
import { AttachFreeInvoiceDraftDto } from './dto-invoice';
import { SupplyBasketLinksService } from './supply-basket-links.service';

const id = () => String(new Types.ObjectId());
const actor = id(), invoiceId = id(), sourceBasketId = id(), sourceOperationId = randomUUID();
const dto = { operationId: randomUUID(), version: 7, requestIds: [id()], targetRequestIds: [id(), id()] };
const ordered = { ...dto, sourceBasketId, sourceOperationId };
const incoming = { _id: new Types.ObjectId(dto.requestIds[0]), num: 1210, status: 'ordered',
  qty: 3, materialId: new Types.ObjectId(), article: 'А', supplierId: new Types.ObjectId() };

describe('C335 — заказанные позиции без счёта', () => {
  it('требует поля происхождения парой, отличает исходную операцию от команды переноса', () => {
    const errors = (value: object) => validateSync(Object.assign(new AttachFreeInvoiceDraftDto(), value));
    expect(errors(dto)).toHaveLength(0);
    expect(errors(ordered)).toHaveLength(0);
    for (const patch of [{ sourceBasketId }, { sourceOperationId }, { sourceBasketId: null, sourceOperationId: null }]) {
      expect(errors({ ...dto, ...patch })).not.toHaveLength(0);
    }
    expect(() => attachDraftCommand(invoiceId, { ...dto, sourceBasketId }, actor)).toThrow(BadRequestException);
    const previous = createHash('sha256').update(JSON.stringify(['freeDraft', actor, invoiceId, dto.operationId,
      dto.version, dto.requestIds, [...dto.targetRequestIds].sort()])).digest('hex');
    expect(attachDraftCommand(invoiceId, dto, actor).hash).toBe(previous);
    const first = attachDraftCommand(invoiceId, ordered, actor);
    expect(first.hash).not.toBe(previous);
    for (const patch of [{ sourceBasketId: id() }, { sourceOperationId: randomUUID() }, { version: 8 }]) {
      expect(attachDraftCommand(invoiceId, { ...ordered, ...patch }, actor).hash).not.toBe(first.hash);
    }
    expect(attachDraftCommand(invoiceId, { ...ordered, targetRequestIds: [...dto.targetRequestIds].reverse() }, actor)).toEqual(first);
  });

  it('защищает плательщика, организацию и позиции с историей, оплатой или приёмкой', () => {
    expect(() => assertOrderedTransfer({}, [incoming])).not.toThrow();
    for (const patch of [{ paid: true }, { maxHistory: true }, { orderInWork: true }, { paidAt: new Date() },
      { receivedQty: 1 }, { receivedTo: 'direct' }, { receiptOrderedQty: 5 }, { receiveUid: 'приход' }]) {
      expect(() => assertOrderedTransfer({}, [incoming, patch])).toThrow(ConflictException);
    }
    for (const patch of [{ maxHistory: true }, { orderInWork: true }, { deliveryDate: new Date() }]) {
      expect(() => assertOrderedTransfer(patch, [incoming])).toThrow(ConflictException);
    }
    expect(() => assertOrderedTransfer({ payerCompanyId: id() }, [{ companyId: id() }])).toThrow(ConflictException);
    expect(() => assertOrderedTransfer({}, [{ organizationId: id() }], id())).toThrow(ForbiddenException);
  });

  function fixture(returned = false) {
    const neighbor = { ...incoming, _id: new Types.ObjectId(), qty: 8, article: 'Б' };
    const rows = [incoming, neighbor];
    const basket = {
      _id: new Types.ObjectId(sourceBasketId), revision: 4, materialIds: [], state: 'submitted',
      orderReceipts: [{ materialIds: [incoming.materialId], result: {
        operationId: sourceOperationId, requestIds: rows.map(row => String(row._id)), invoiceIds: [],
      } }],
      returnReceipts: returned ? [{ operationId: sourceOperationId }] : [],
    };
    const query = (value: unknown) => ({ session() { return this; }, lean() { return this; }, exec: async () => value });
    const baskets = { findOne: () => query(basket), find: () => query([basket]),
      updateOne: jest.fn().mockReturnValue(query({ matchedCount: 1 })) };
    const links = { exists: () => ({ session: async () => false }) };
    const db = { db: { collection: () => ({ find: () => ({ toArray: async () => rows }) }) } };
    const service = new SupplyBasketLinksService(db as never, links as never, baskets as never, null!);
    return { basket, baskets, rows, service };
  }

  it('подтверждает принадлежность, помечает исходную операцию и оставляет квитанцию и соседа на месте', async () => {
    const { basket, baskets, rows, service } = fixture();
    const before = JSON.stringify([basket, rows]);
    const source = await service.orderedInvoiceSource(sourceBasketId, sourceOperationId, dto.requestIds, null, null, null!);
    await service.markBasketInvoiceMerge(source, [], invoiceId, actor, null!);
    expect(baskets.updateOne).toHaveBeenCalledTimes(1);
    const [where, change] = baskets.updateOne.mock.calls[0];
    expect(where).toEqual({ _id: basket._id, revision: 4 });
    expect(change.$inc).toEqual({ revision: 1 });
    expect(change.$set.orderDraftChanges[0]).toMatchObject({ operationId: sourceOperationId, adoptedInvoiceIds: [invoiceId] });
    expect(change.$set.orderReceipts).toBeUndefined();
    const [packet] = currentBasketOrderPackets({ ...basket, ...change.$set });
    expect(packet.requestIds).toEqual(rows.map(row => String(row._id)));
    expect(packet.invoiceIds).toEqual([invoiceId]);
    expect(JSON.stringify([basket, rows])).toBe(before);
  });

  it('отказывает при подмене одной позиции, чужой операции и уже возвращённой партии', async () => {
    const { service, baskets } = fixture();
    const read = (op: string, ids: string[]) => service.orderedInvoiceSource(sourceBasketId, op, ids, null, null, null!);
    await expect(read(sourceOperationId, [...dto.requestIds, id()])).rejects.toThrow(ConflictException);
    await expect(read(randomUUID(), dto.requestIds)).rejects.toThrow(ConflictException);
    await expect(fixture(true).service.orderedInvoiceSource(sourceBasketId, sourceOperationId,
      dto.requestIds, null, null, null!)).rejects.toThrow(ConflictException);
    expect(baskets.updateOne).not.toHaveBeenCalled();
  });
});
