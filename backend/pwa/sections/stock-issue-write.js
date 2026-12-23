import { api } from '../core/api.js';
import { newKey } from '../core/write-retry.js';

export const availableQty = it => it.free ?? (it.quantity - (it.reservedQty || 0));

// Повторы живут только в открытой панели. Учитываем назначение и состав,
// не завися от порядка ввода. При повторе отправляем исходное тело целиком.
export function createIssueWriter() {
  const pending = new Map();
  return async (kind, body, personId) => {
    const lines = [...body.lines].sort((a, b) => a.materialId.localeCompare(b.materialId));
    const key = JSON.stringify([kind, { ...body, lines }, personId]);
    if (!pending.has(key)) pending.set(key, { ...body, clientUid: newKey() });
    const command = pending.get(key);
    const result = await api(kind === 'out' ? '/stock/batch' : '/stock/reserve-list',
      { method: 'POST', body: command, writeKey: command.clientUid });
    if (!result?.batchId || result.queued || (kind === 'out' ? result.type !== 'out' : !Array.isArray(result.lines))) {
      throw new Error('Сервер не подтвердил операцию. Проверьте результат перед повтором.');
    }
    pending.delete(key);
    return result;
  };
}
