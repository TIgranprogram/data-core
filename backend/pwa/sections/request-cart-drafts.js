/** Редактируемая корзина и каждый отправленный пакет хранятся отдельно, в пространстве пользователя. */
const retained = new Map();
const empty = () => ({ rows: [], pending: null });
const packetKey = (key, uid) => key + ':send:' + uid;

export function readCart(key) {
  try {
    if (retained.has(key)) return retained.get(key);
    const saved = JSON.parse(localStorage.getItem(key));
    return Array.isArray(saved?.rows) ? saved : empty();
  } catch { return retained.get(key) || empty(); }
}

export function storeCart(key, draft) {
  retained.set(key, draft);
  try {
    if (draft.rows.length || draft.pending || draft.shareAttempt) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
    retained.delete(key);
    return true;
  } catch { return false; } // В памяти сеанса черновик остаётся доступен.
}

export const storageUnavailable = 'Не удалось сохранить отправку в браузере. Освободите место в хранилище сайта или разрешите запись и попробуйте снова.';

export function freezeCart(key, draft) {
  const uid = draft.pending.clientUid;
  const id = packetKey(key, uid);
  const previous = localStorage.getItem(key);
  const oldUid = JSON.parse(previous)?.pending?.clientUid;
  if (oldUid && oldUid !== uid) throw new Error(storageUnavailable);
  const serialized = JSON.stringify(draft);

  // Активный ключ — точка атомарной фиксации: при перерыве до переноса
  // после перезагрузки видна одна команда с прежним UID, а не новый черновик.
  if (!oldUid) localStorage.setItem(key, serialized);
  try {
    localStorage.setItem(id, serialized);
  } catch (error) {
    if (!oldUid) {
      try {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      } catch {
        // При невозможности отката на диске осталась команда старого формата.
        retained.delete(key);
      }
    }
    throw error;
  }
  retained.delete(id);
  retained.delete(key);
  localStorage.removeItem(key);
}

export function archiveActivePending(key) {
  const active = readCart(key);
  if (active.pending) freezeCart(key, active);
}

export function storedRequest(key, uid) {
  for (const id of [packetKey(key, uid), key]) {
    try {
      const request = JSON.parse(localStorage.getItem(id))?.pending;
      if (request?.clientUid === uid && Array.isArray(request.items)) return request;
    } catch { /* Память сеанса не подтверждает сохранность команды. */ }
  }
  return null;
}

export function unconfirmedCarts(key) {
  const prefix = packetKey(key, '');
  const keys = new Set(retained.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) keys.add(localStorage.key(i));
  } catch { /* Используем пакеты текущего сеанса. */ }
  return [...keys].filter(k => k?.startsWith(prefix)).map(readCart).filter(d => d.pending);
}

export function confirmCart(key, uid) {
  storeCart(packetKey(key, uid), empty());
  if (readCart(key).pending?.clientUid === uid) storeCart(key, empty());
}

/** Убирает только выбранную отправку, включая черновик старого формата. */
export function discardCart(key, uid) {
  const id = packetKey(key, uid);
  const legacy = readCart(key).pending?.clientUid === uid;
  localStorage.removeItem(id);
  if (legacy) localStorage.removeItem(key);
  retained.delete(id);
  if (legacy) retained.delete(key);
}
