import type { MaxInvoiceStage } from './max-invoice.dto';

/** Приёмка и отмена имеют приоритет над подтверждением MAX. */
export function maxStage(row: { status?: unknown; invoiceId?: unknown; maxConfirmation?: unknown }) {
  const mark = row.maxConfirmation as MaxInvoiceStage | undefined;
  return row.status === 'ordered' && mark && mark.invoiceId === String(row.invoiceId) ? mark.stage : undefined;
}

/** Выражение для фильтра, счётчиков и суммы: один ключ рабочей колонки. */
export const requestBoardKey = {
  $switch: {
    branches: [
      { case: { $ne: ['$status', 'ordered'] }, then: { $ifNull: ['$status', 'requested'] } },
      ...(['received_direct', 'awaiting_receipt'] as const).map(stage => ({
        case: { $and: [{ $eq: ['$maxConfirmation.invoiceId', { $toString: '$invoiceId' }] }, { $eq: ['$maxConfirmation.stage', stage] }] },
        then: stage === 'received_direct' ? 'received' : 'paid',
      })),
      { case: { $eq: ['$paid', true] }, then: 'paid' },
    ],
    default: 'ordered',
  },
};
