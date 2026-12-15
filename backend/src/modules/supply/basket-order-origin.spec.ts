import { Types } from 'mongoose';
import { basketOrderPackets, chooseOrderOrigin, currentBasketOrderPackets, draftOrderChange, unreleasedBasketOrderIds } from './basket-order-origin';
import type { BasketOriginSource } from './basket-order-origin';

const operationId = 'c3350000-0000-4000-8000-000000000001';
const invoice = new Types.ObjectId().toHexString();
const neighbour = new Types.ObjectId().toHexString();
const target = new Types.ObjectId().toHexString();
const requestIds = [new Types.ObjectId().toHexString(), new Types.ObjectId().toHexString()];
const basket: BasketOriginSource = {
  _id: new Types.ObjectId(), materialIds: [],
  orderReceipts: [{ hash: 'order', materialIds: [], result: { requestIds, invoiceIds: [invoice, neighbour], operationId, revision: 1, remaining: 0 } }],
};

describe('C335: происхождение заказанных заявок при объединении', () => {
  it('допускает целевой счёт только в актуальной проекции, сохраняя исходную квитанцию и соседа', () => {
    const source = { ...basket, orderDraftChanges: [{ operationId, added: [], removedRequestIds: [], adoptedInvoiceIds: [target, target] }] };
    const [historical] = basketOrderPackets(source);
    const [current] = currentBasketOrderPackets(source);
    expect(historical.invoiceIds).toEqual([invoice, neighbour]);
    expect(current).toMatchObject({ operationId, requestIds, invoiceIds: [invoice, neighbour, target] });
    expect(draftOrderChange(source, operationId)).toBeDefined();
    expect(chooseOrderOrigin([{ packet: historical }, { packet: current }], target)).toEqual({ packet: current });
  });

  it('маркирует добавленную операцию для отказа старого возврата без изменения её состава', () => {
    const source = { ...basket, orderDraftChanges: [{ operationId, added: [], removedRequestIds: [] }] };
    expect(currentBasketOrderPackets(source)).toEqual(basketOrderPackets(source));
    expect(draftOrderChange(source, operationId)).toBeDefined();
  });

  it('подтверждает индивидуальное снятие или полный возврат, сохраняя исходные квитанции', () => {
    const changed = { ...basket, orderDraftChanges: [{ operationId, added: [], removedRequestIds: [requestIds[0]] }] };
    expect(unreleasedBasketOrderIds(changed)).toEqual(new Set([requestIds[1]]));
    const returned = { operationId, requestIds: [...requestIds].reverse(), returnedAt: new Date(), returnedBy: new Types.ObjectId() };
    expect(unreleasedBasketOrderIds({ ...basket, returnReceipts: [returned] })).toEqual(new Set());
    expect(unreleasedBasketOrderIds({ ...basket, returnReceipts: [{ ...returned, requestIds: [requestIds[0]] }] }))
      .toEqual(new Set(requestIds));
  });

  it('не превращает сырую связь из повреждённой или неоднозначной квитанции в свободную заявку', () => {
    const saved = basket.orderReceipts![0];
    const damaged = { ...saved, linkedRequestIds: requestIds.map(id => new Types.ObjectId(id)),
      result: { ...saved.result, invoiceIds: [invoice, invoice] } };
    const change = { operationId, added: [], removedRequestIds: [...requestIds] };
    for (const orderReceipts of [[damaged], [saved, damaged]]) {
      expect(unreleasedBasketOrderIds({ ...basket, orderReceipts, orderDraftChanges: [change] })).toEqual(new Set(requestIds));
    }
  });

  it('учитывает сырой ID даже при повреждении формы документа, не принимая такую квитанцию', () => {
    const [orderId, linkedId] = requestIds;
    const orderReceipts = { result: { operationId, requestIds: orderId }, linkedRequestIds: linkedId };
    const addedId = new Types.ObjectId().toHexString();
    const orderDraftChanges = { operationId, added: { requestId: addedId }, removedRequestIds: requestIds };
    const malformed = { ...basket, orderReceipts, orderDraftChanges } as unknown as BasketOriginSource;
    expect(unreleasedBasketOrderIds(malformed)).toEqual(new Set([orderId, linkedId, addedId]));
  });
});
