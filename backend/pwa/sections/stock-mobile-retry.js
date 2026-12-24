import { newKey } from '../core/write-retry.js';

// Один экземпляр на весь раздел, в том числе при переходе назад.
export function createStockMove(call) {
  const retry = createStockRetry(newKey);
  const send = (path, body) => call(path, { method: 'POST', body, writeKey: body.clientUid });
  return (path, body) => retry(path, body, send);
}

// Ключ хранится только до подтверждения в текущем экране, без фоновой отправки.
const sortedFields = (_, value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  : value);

export function createStockRetry(uid) {
  const pending = new Map();
  return (path, body, send) => {
    const requestId = /^\/supply\/requests\/([^/]+)\/receive$/.exec(path)?.[1];
    // После возврата к заявке остаток уже мог уменьшиться. Флаг partial вычислен
    // из него, поэтому при повторе того же количества нужен исходный флаг.
    const fields = requestId ? { ...body, partial: undefined } : body;
    const key = JSON.stringify([path, fields], sortedFields);
    let intent = pending.get(key);
    if (!intent) {
      intent = { payload: JSON.stringify({ ...body, clientUid: uid() }) };
      pending.set(key, intent);
    }
    if (!intent.sending) {
      intent.sending = Promise.resolve().then(async () => {
        const command = JSON.parse(intent.payload);
        const result = await send(path, command);
        const confirmed = requestId
          ? (result?.id ?? result?._id) === requestId
          : typeof result?.batchId === 'string' && result.batchId.trim() && result.type === command.type;
        if (!confirmed || result.queued) {
          throw Object.assign(new Error('Сервер не подтвердил операцию.'), { writeOutcomeUnknown: true });
        }
        pending.delete(key);
        return result;
      }).finally(() => { intent.sending = null; });
    }
    return intent.sending;
  };
}
