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
    if (draft.rows.length || draft.pending) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
    retained.delete(key);
  } catch { /* Память сеанса доступна при блокировке хранилища. */ }
}

export function freezeCart(key, draft) {
  const id = packetKey(key, draft.pending.clientUid);
  storeCart(id, draft);
  storeCart(key, empty());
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
