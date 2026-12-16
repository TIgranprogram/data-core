import { BadRequestException } from '@nestjs/common';
import type { DirectReceiptTarget } from './cost-center';
import { factDate, moscowToday, roundMoney } from './invoice-financials';
import type { ImportActionItemDto, ImportActionPreviewDto } from './supply-import-action.dto';
import type { ImportInvoice } from './supply-imports-match';
import { MAX_HISTORY_LOCK } from './supply-max-history';

export type ActionOptions = Omit<ImportActionPreviewDto, 'items'>;

export const consequences = {
  payment: 'Будет записан факт оплаты на указанную сумму. Перевода денег и приёмки не будет.',
  stock: 'Остатки основного склада увеличатся на указанные количества. Оплата не изменится.',
  direct: 'Выбранные позиции будут получены по назначению целиком без движения по складу. Оплата не изменится.',
  cancel: 'Для этих счетов нет разрешённой групповой отмены. Счета и заявки останутся без изменений.',
};

export function destination(options: ActionOptions): DirectReceiptTarget {
  if (options.directOrderId && !options.directCostCenter && !options.destination) return { directOrderId: options.directOrderId };
  if (!options.directOrderId && options.directCostCenter && options.destination?.trim()) {
    return { directCostCenter: options.directCostCenter, directCostObject: options.destination.trim() };
  }
  throw new BadRequestException('Укажите заказ либо направление и назначение прямой поставки');
}

export function validateAction({ items, ...options }: ImportActionPreviewDto) {
  if (new Set(items.map(item => item.id.toLowerCase())).size !== items.length) throw new BadRequestException('Счёт указан дважды');
  const { action, date, basis, reason, warehouseId, directOrderId, directCostCenter } = options;
  if (action !== 'cancel') factDate(date || '');
  if (action === 'payment' && !basis?.trim()) throw new BadRequestException('Укажите основание подтверждённой оплаты');
  if (action === 'cancel' && !reason?.trim()) throw new BadRequestException('Укажите причину отмены');
  if (action === 'stock' && !warehouseId) throw new BadRequestException('Укажите склад');
  if (action === 'direct') destination(options);
  if ((action !== 'direct' && (directOrderId || directCostCenter || options.destination)) ||
      (action !== 'stock' && warehouseId) || (action !== 'payment' && basis) || (action !== 'cancel' && reason) ||
      items.some(item => (action !== 'payment' && item.amount != null) || (action !== 'stock' && action !== 'direct' && item.lines))) {
    throw new BadRequestException('Параметры относятся к разным действиям');
  }
  return options;
}

/** Исключённую строку не возвращаем в набор даже при устранении причины после просмотра. */
export function exclusion(options: ActionOptions, item: ImportActionItemDto, invoice: ImportInvoice) {
  const { action, companyId } = options;
  if (invoice.maxHistory) return MAX_HISTORY_LOCK;
  if (invoice.id !== item.id || invoice.version !== item.version) return 'Счёт изменился. Обновите список';
  if (!invoice.companyId || (companyId && companyId !== invoice.companyId)) return 'Проверьте нашу компанию';
  if (invoice.reason || invoice.amount == null) return 'Счёт требует сверки';
  if (invoice.status === 'cancelled') return 'Счёт уже отменён';
  if (action === 'cancel') {
    if (invoice.status === 'paid' || invoice.paidAmount || invoice.receivedQty) return 'По счёту есть оплата или приёмка. Отмена запрещена';
    return 'Штатная отмена счёта недоступна. Удаление и отвязка заявок не выполняются';
  }
  if (action === 'payment') {
    if (invoice.currency !== 'RUB') return 'Валютный платёж требует указания курса и исходной суммы в карточке';
    if (invoice.balance == null) return 'Сначала сверьте предыдущие платежи в карточке';
    if (invoice.balance <= 0 || invoice.status === 'paid') return 'Счёт уже оплачен';
    if (invoice.status !== 'issued') return 'Сначала выставьте счёт';
    if (!item.amount || item.amount <= 0 || roundMoney(item.amount) !== item.amount) return 'Укажите фактически оплаченную сумму в рублях';
    if (item.amount > invoice.balance) return 'Оплата превышает непогашенный остаток';
    return;
  }
  if (options.date !== moscowToday()) return 'Приёмка проводится только за сегодня по Москве';
  if (!item.lines?.length) return 'Выберите полученные позиции';
  const lines = new Map(invoice.lines.map(line => [line.id, line]));
  for (const { id, quantity } of item.lines) {
    const row = lines.get(id);
    if (!row) return 'Позиция указана дважды или не входит в счёт';
    lines.delete(id);
    if (action === 'stock' && row.kind && row.kind !== 'goods') return 'На склад можно принять только товарную позицию';
    if (!row.materialId || !row.quantity || row.status === 'cancelled') return 'Проверьте номенклатуру и количество позиции';
    const remaining = Number((row.quantity - row.receivedQty).toPrecision(15));
    if (row.status === 'received' || remaining <= 0) return 'Позиция уже принята';
    if (!(quantity > 0) || quantity > remaining) return 'Принимаемое количество превышает остаток позиции';
    if (action === 'direct' && (row.receivedQty || quantity !== row.quantity)) return 'Напрямую можно получить только целую позицию без предыдущей приёмки';
  }
}
