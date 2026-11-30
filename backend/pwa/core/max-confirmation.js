/** Подтверждение MAX относится к снабжению. Денежный учёт использует платежи. */
export const storedSupplyKey = row => row.status === 'ordered' && row.paid ? 'paid' : row.status || 'requested';

export function maxStage(row) {
  const mark = row?.maxConfirmation;
  if (!mark?.invoiceId || !['received_direct', 'awaiting_receipt'].includes(mark.stage)) return null;
  if (row.invoiceId) return row.status === 'ordered' && mark.invoiceId === String(row.invoiceId) ? mark.stage : null;
  return ['draft', 'issued', 'paid'].includes(row.status) && mark.invoiceId === String(row.id) ? mark.stage : null;
}

export function maxReceiptLabel(row) {
  if (row.status === 'received') {
    if (row.receivedTo === 'stock') return 'Принято на склад';
    if (row.receivedTo === 'direct') return 'Получено без склада';
    return 'Получено';
  }
  const stage = maxStage(row);
  if (stage === 'received_direct') return 'Получено без склада · MAX';
  if (stage === 'awaiting_receipt') return 'Оплачено в MAX · ждём получения';
  return '';
}
