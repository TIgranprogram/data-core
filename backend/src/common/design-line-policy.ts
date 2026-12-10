type Row = Record<string, unknown>;

export const DESIGN_LINE_PROJECTION = { orderId: 1, deletedAt: 1, cancelledAt: 1, productId: 1, lineType: 1, serviceId: 1, matchStatus: 1 } as const;
export const UNASSIGNED_DESIGN_QUEUE = { status: 'queue', assigneeId: null } as const;

/** Для старой строки допустимо ручное проектирование без изделия, пока строка явно не помечена как «не изделие». */
export function isDesignLine(line: Row, productKind?: unknown): boolean {
  if (line.lineType === 'service' || productKind === 'service' || productKind === 'work') return false;
  if (line.lineType === 'product' || line.lineType === 'new_product') return true;
  return !line.serviceId && line.matchStatus !== 'none';
}

/** Старая очередь услуг не участвует в распределении и проверках готовности договора. */
export function isSuppressedDesignTask(task: Row, line?: Row, productKind?: unknown): boolean {
  return task.deletedAt == null && task.status === UNASSIGNED_DESIGN_QUEUE.status && task.assigneeId == null
    && task.incomeId != null && task.orderId != null && line !== undefined && line.deletedAt == null && line.cancelledAt == null
    && String(task.incomeId) === String(line._id) && String(task.orderId) === String(line.orderId)
    && !isDesignLine(line, productKind);
}
