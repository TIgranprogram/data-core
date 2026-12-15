import { Types } from 'mongoose';
import { basketOrderPackets, chooseOrderOrigin, currentBasketOrderPackets, draftOrderChange } from './basket-order-origin';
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
});
