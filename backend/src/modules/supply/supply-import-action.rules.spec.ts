import { moscowToday } from './invoice-financials';
import { destination, exclusion, validateAction, type ActionOptions } from './supply-import-action.rules';
import type { ImportInvoice } from './supply-imports-match';

describe('C284 — исключения предпросмотра', () => {
  const item = { id: 'a', version: 'v1' };
  const date = moscowToday();
  const payment: ActionOptions = { action: 'payment', date, basis: 'Документ 1' };
  const direct: ActionOptions = { action: 'direct', date, directCostCenter: 'office', destination: 'Офис' };
  const stock: ActionOptions = { action: 'stock', date, warehouseId: 'w' };
  const invoice = {
    ...item, amount: 1000, currency: 'RUB', status: 'issued', balance: 600, paidAmount: 400, companyId: '1',
    lines: [{ id: 'b', quantity: 5, receivedQty: 3, materialId: 'm' }, { id: 'c', quantity: 3, receivedQty: 0, materialId: 'm' }],
  } as ImportInvoice;
  it('требует дату и основание, отклоняет несовместимые действия и повтор идентификатора', () => {
    expect(() => validateAction({ ...payment, items: [item], basis: ' ' })).toThrow(/основание/);
    expect(() => validateAction({ ...payment, items: [item], date: '2025-02-29' })).toThrow(/Дата/);
    expect(() => validateAction({ ...payment, items: [item], warehouseId: 'w' })).toThrow(/разным/);
    expect(() => validateAction({ ...payment, items: [item, { ...item, id: 'A' }] })).toThrow(/дважды/);
    expect(() => validateAction({ action: 'cancel', items: [item] })).toThrow(/причину/);
  });
  it('принимает только непогашенную рублёвую сумму без спорных фактов и смены компании', () => {
    const pay = { ...item, amount: 600 };
    expect(exclusion(payment, pay, invoice)).toBeUndefined();
    expect(exclusion(payment, { ...pay, amount: 600.01 }, invoice)).toMatch(/остаток/);
    expect(exclusion(payment, pay, { ...invoice, balance: null })).toMatch(/сверьте/);
    expect(exclusion(payment, pay, { ...invoice, status: 'draft' })).toMatch(/выставьте/);
    expect(exclusion(payment, pay, { ...invoice, currency: 'USD' })).toMatch(/курс/);
    expect(exclusion({ ...payment, companyId: '2' }, pay, invoice)).toMatch(/компанию/);
    expect(exclusion({ action: 'cancel', reason: 'Причина' }, item, invoice)).toMatch(/запрещена/);
  });
  it('исключает нескладскую позицию из прихода, сохраняя товарную часть и проверку платежа', () => {
    const mixed = { ...invoice, lines: [invoice.lines[0], { ...invoice.lines[1], kind: 'service', materialId: undefined }] };
    expect(exclusion(stock, { ...item, lines: [{ id: 'c', quantity: 3 }] }, mixed)).toMatch(/только товарную/);
    expect(exclusion(stock, { ...item, lines: [{ id: 'b', quantity: 2 }] }, mixed)).toBeUndefined();
    expect(exclusion(payment, { ...item, amount: 600 }, mixed)).toBeUndefined();
  });
  it('различает поступление остатка и прямое получение целой позиции', () => {
    const line = { id: 'b', quantity: 2 };
    const part = { ...item, lines: [line] };
    expect(exclusion(stock, part, invoice)).toBeUndefined();
    expect(exclusion(direct, part, invoice)).toMatch(/целую/);
    expect(exclusion(stock, { ...part, lines: [line, line] }, invoice)).toMatch(/дважды/);
    expect(exclusion(stock, { ...part, lines: [{ ...line, quantity: 2.001 }] }, invoice)).toMatch(/остаток/);
    expect(exclusion({ ...stock, date: '2000-01-01' }, part, invoice)).toMatch(/сегодня/);
    expect(exclusion(direct, { ...item, lines: [{ id: 'c', quantity: 3 }] }, invoice)).toBeUndefined();
    expect(destination(direct)).toEqual({ directCostCenter: 'office', directCostObject: 'Офис' });
    expect(() => destination({ ...direct, directOrderId: 'заказ' })).toThrow(/назначение/);
  });
});
