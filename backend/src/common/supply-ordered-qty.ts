/** Исходное количество закупки: частичная приёмка оставляет в qty рабочий остаток. */
export function supplyOrderedQty(row: Record<string, unknown>): number | null {
  const planned = Number(row.receiptOrderedQty);
  if (Number.isFinite(planned) && planned > 0) return planned;
  const qty = Number(row.qty);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  const received = Number(row.receivedQty) || 0;
  if (row.status === 'received' && received && received !== qty) return null;
  return row.status !== 'received' && received > 0 ? Number((qty + received).toPrecision(15)) : qty;
}
