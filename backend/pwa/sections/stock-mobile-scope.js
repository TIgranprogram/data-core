import { captureRequestSession, session } from '../core/api.js';
import { resetOrdersLookup } from '../core/orders-lookup.js';

// Область запроса меняется при новом входе и пересмотре прав. Обновление токена
// прежнего пользователя само по себе не сбрасывает выбор получателя.
const owner = () => {
  const user = session.realUser;
  return JSON.stringify([user?.id, user?.organizationId]);
};

export function createStockScope() {
  const request = captureRequestSession();
  const initial = owner();
  const memo = new Map();
  let expired = false;

  // У соседних экранов общий минутный кэш заказов без привязки к пользователю.
  resetOrdersLookup();

  function check() {
    request.check();
    if (expired || owner() !== initial) {
      expired = true;
      throw Object.assign(new Error('Сеанс изменился'), { name: 'AbortError', sessionCancelled: true });
    }
  }

  function current() {
    try { check(); return true; } catch { return false; }
  }

  function once(key, load) {
    check();
    if (!memo.has(key)) {
      const result = load().catch(error => {
        memo.delete(key);
        throw error;
      });
      memo.set(key, result);
    }
    // Сеанс может смениться и до чтения уже готового результата.
    return memo.get(key).finally(check);
  }

  return { current, check, once, lastIssue: null, feedKind: 'out' };
}
