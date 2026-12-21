import { api } from './api.js';

/**
 * Обновление без F5 (СМ.9): раз в 20 с лёгкий запрос версий данных, только в открытой вкладке, и сразу при возврате в окно.
 * Изменился раздел — `onChange(ключи)`. Если человек сейчас вводит данные (`busy`), обновление ждёт следующей проверки и не теряется.
 * Своя запись не считается чужой: экран уже обновился, новые версии просто запоминаются.
 */
const EVERY = 20000, AFTER_OWN_WRITE = 1500;
let timer = 0, last = null, waiting = new Set(), hooks = null;
let pending = null;

async function tick({ quiet = false } = {}) {
  if (!hooks || document.hidden) return;
  // Возврат в окно вызывает сразу focus и visibilitychange. После своей записи
  // нужна свежая версия, даже если предыдущая проверка ещё выполняется.
  if (pending) {
    if (quiet || pending.quiet || pending.next) {
      // Обычная проверка имеет приоритет, иначе тихая поглотит чужую запись.
      pending.next = { quiet: quiet && pending.next?.quiet !== false };
      if (!quiet) pending.quiet = false;
    }
    return;
  }
  const request = pending = { quiet, next: null };
  let now;
  try { now = await api('/me/versions'); } catch { return; }
  finally {
    if (pending === request) {
      pending = null;
      if (request.next) tick(request.next);
    }
  }
  if (!hooks || request.cancelled) return;
  if (!now?.live) return;
  if (last && last.epoch === now.epoch && !request.quiet) for (const k of Object.keys(now.v)) if (now.v[k] !== last.v[k]) waiting.add(k);
  last = now;
  if (waiting.size && !hooks.busy()) { const keys = waiting; waiting = new Set(); hooks.onChange(keys); }
}

const onVisible = () => { if (!document.hidden) tick(); };
let ownTimer = 0;
const onOwnWrite = () => { clearTimeout(ownTimer); ownTimer = setTimeout(() => tick({ quiet: true }), AFTER_OWN_WRITE); };

export function startLiveSync(h) {
  if (hooks) return;
  hooks = h;
  timer = setInterval(tick, EVERY);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  document.addEventListener('dc:changed', onOwnWrite);
  tick();
}

export function stopLiveSync() {
  if (pending) pending.cancelled = true;
  pending = null;
  clearInterval(timer); clearTimeout(ownTimer);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('focus', onVisible);
  document.removeEventListener('dc:changed', onOwnWrite);
  hooks = null; last = null; waiting = new Set();
}
