import { canOpen, mobileOnly } from './route-access.js';
import { isBackgroundPath, newKey, withWriteRetry } from './write-retry.js';
import { applyView, canViewAsUser, clearViewAsStore, viewAsActive, VIEW_AS_BLOCK } from './view-as.js';
import { errorContext, reportableHttpError } from './error-context.js';
import { rateLimitDeadline } from './rate-limit-retry.js';

/** Связь с сервером: JWT + обновление сессии, понятные русские ошибки (CANON §2 «Тексты»). */
export const PREFIX = location.pathname.replace(/\/app(\/.*)?$/, ''); // '' локально или '/db' за nginx
const API = PREFIX + '/api';

// «Запомнить меня»: вход в localStorage (90 дней скользящий); без галочки — в sessionStorage (до закрытия браузера)
const sessionOnly = () => {
  try { return !!(sessionStorage.getItem('dca_refresh') || sessionStorage.getItem('dca_private_session')); }
  catch { return false; }
};
const authStore = () => sessionOnly() ? sessionStorage : localStorage;
const SESSION_MARK = 'dca_session_epoch';
const store = {
  get(k) { try { return authStore().getItem(k) || ''; } catch { return ''; } },
  set(k, v) {
    try {
      const st = sessionOnly() ? sessionStorage : localStorage;
      if (v) st.setItem(k, v); else { sessionStorage.removeItem(k); localStorage.removeItem(k); }
    } catch { /* приватный режим */ }
  },
};

export const session = {
  get access() { return store.get('dca_access'); }, set access(v) { store.set('dca_access', v); },
  get refresh() { return store.get('dca_refresh'); }, set refresh(v) { store.set('dca_refresh', v); },
  /** Пользователь из dca_user, без просмотра роли. */
  get realUser() { try { return JSON.parse(store.get('dca_user') || 'null'); } catch { return null; } },
  /** С наложением «Смотреть как», если оно включено у настоящего админа. */
  get user() { return applyView(this.realUser); },
  set user(v) { store.set('dca_user', v ? JSON.stringify(v) : ''); },
  clear() { replaceSession(); },
  /** Пункт «Смотреть как» — только настоящий admin/owner, до наложения. */
  get canViewAs() { return canViewAsUser(this.realUser); },
  /** SK-8c: роль для прав — у своей роли («Кладовщик») это её «права как у» (baseRole), у встроенной — она сама. */
  get role() { const u = this.user; return u?.baseRole || u?.role; },
  /** Может ли менять данные (как на сервере: admin, manager). */
  // Иерархия ролей (backend common/roles-hierarchy.ts): директор ⊃ бухгалтер ⊃ менеджер ⊃ наблюдатель
  get canEdit() { return ['admin', 'director', 'accountant', 'manager'].includes(this.role) || this.user?.isOwner === true; },
  /** Править заказы, договоры, позиции и брони (как canShip): админ, менеджер, владелец. Директор и бухгалтер — только смотрят. */
  get canEditOrders() { return ['admin', 'manager'].includes(this.role) || this.user?.isOwner === true; },
  /** Суммы, доходы, платёжный календарь — галочка «Деньги» роли (user.canMoney с сервера); нет поля (старый кэш) — по ролям. */
  get canMoney() { if (typeof this.user?.canMoney === 'boolean') return this.user.canMoney; return ['admin', 'director', 'accountant', 'manager'].includes(this.role) || this.user?.isOwner === true; },
  get canPayroll() { if (!this.canMoney) return false; return ['admin', 'director', 'accountant'].includes(this.role) || this.user?.isOwner === true; },
  /** Админ или владелец — редкие правки (позиции счёта до приёмки и т. п.). */
  get isAdmin() { return this.role === 'admin' || this.user?.isOwner === true; },
  get name() { const u = this.user; return u?.displayName || u?.username || ''; },
  /** SK-8b: виден ли раздел меню по галочкам роли (user.sections; нет списка — всё как раньше; «Сегодня» и админ — всегда).
   *  Сессия хранится в localStorage — без связи работает по последнему входу / /auth/me. */
  sees(id) { return canOpen(this, id); },
  /** Ассистент кладовщика открывает единственный мобильный экран. */
  get onlyStockMobile() { return mobileOnly(this.user); },
  /** Раздел «Документация» (паспорта, шаблоны, архив) открыт этой роли. */
  seesDocs() { return this.sees('docs'); },
};

export const canUseRequestCart = () => session.user?.requestCartCreate === true || session.user?.isOwner === true;
/** Может ли менять записи раздела: свои права раздела (section.canEdit, напр. паспорта — директор/админ) или общее правило. */
export const canEditSection = (section) => (section?.canEdit ? !!section.canEdit() : session.canEdit);

export class ApiError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}
export class AuthError extends ApiError {}

class SessionChanged extends Error {
  constructor() {
    super('Сеанс изменился');
    this.name = 'AbortError';
    this.sessionCancelled = true;
  }
}

function sessionStamp() {
  let marker = '';
  try { marker = authStore().getItem(SESSION_MARK) || ''; } catch { /* приватный режим */ }
  return { marker, local: !sessionOnly(), owner: clientErrorOwner() };
}
const makeScope = () => ({
  ...sessionStamp(), controller: new AbortController(), inflight: new Map(), refreshing: null,
  waiters: 0, restored: false,
});
let requestScope = makeScope();

function stopScope(scope) {
  if (scope.controller.signal.aborted) return;
  scope.controller.abort(new SessionChanged());
  if (scope.waiters) events.onWait(false, false);
}

export function resetRequestScope() {
  stopScope(requestScope);
  requestScope = makeScope();
  confirmToken = null;
  lastVersion.clear();
}

function replaceSession(next, remember = true) {
  const previous = sessionOnly() ? sessionStorage : localStorage;
  const target = next && remember ? localStorage : next ? sessionStorage : previous;
  for (const storage of new Set([previous, target])) {
    try { storage.setItem(SESSION_MARK, 'pending'); } catch { /* приватный режим */ }
  }
  try {
    for (const key of ['dca_access', 'dca_refresh', 'dca_user']) previous.removeItem(key);
    if (next) {
      if (remember) sessionStorage.removeItem('dca_private_session');
      else sessionStorage.setItem('dca_private_session', '1');
      target.setItem('dca_refresh', next.refresh);
      target.setItem('dca_access', next.access);
      target.setItem('dca_user', JSON.stringify(next.user));
    } else if (previous === sessionStorage) sessionStorage.setItem('dca_private_session', '1');
    Object.keys(localStorage).filter(k => k.startsWith('dca_dict:')).forEach(k => localStorage.removeItem(k));
  } catch { /* приватный режим */ }
  finally {
    for (const storage of new Set([previous, target])) {
      try { storage.setItem(SESSION_MARK, newKey()); } catch { /* приватный режим */ }
    }
  }
  clearViewAsStore();
  errorContext.clear();
  resetRequestScope();
}

function assertScope(scope) {
  scope.controller.signal.throwIfAborted();
  const stamp = sessionStamp();
  if (stamp.marker === 'pending' || stamp.marker !== scope.marker || stamp.local !== scope.local ||
      (scope.owner && stamp.owner !== scope.owner)) {
    stopScope(scope);
    throw scope.controller.signal.reason;
  }
}

/** Для потребителей, у которых собственная очередь или прогресс загрузки. */
export function captureRequestSession(method) {
  const scope = requestScope;
  return {
    marker: scope.marker,
    signal: scope.controller.signal,
    check: () => {
      assertScope(scope);
      if (method) guardViewAsWrite(method);
    },
  };
}

/** Слушатели: потеря сессии (показать вход), связь (полоса «нет связи»), сбой запроса (ОШ2: core/errors.js → /client-errors). */
export const events = { onAuthLost: () => {}, onSessionChanged: () => {}, onNet: (_ok) => {}, onFail: (_err, _ctx) => {}, onWait: (_on, _restored) => {} };
globalThis.window?.addEventListener?.('storage', (event) => {
  if (event.key !== SESSION_MARK && event.key !== null) return;
  const stamp = sessionStamp();
  if (!requestScope.local || stamp.marker === requestScope.marker) return;
  stopScope(requestScope);
  if (stamp.marker !== 'pending') events.onSessionChanged();
});
globalThis.document?.addEventListener?.('dc:view-as', () => resetRequestScope());
/** SW-6: сколько записей сейчас ждут сервер (полоса «Нет соединения… запрос сохранён» — пока больше нуля). */
/** Неудачный запрос, включая 4xx, — в журнал; ошибку бросить дальше без изменения сообщения/поведения формы.
 *  Обрыв связи на фоновом опросе (версии, колокольчик, чат — раз в 20 с) не сбой сайта: интернет моргнул у человека (14.11: 14 записей за минуту). */
function failed(e, url, method, signal) {
  if (e?.sessionCancelled || (signal?.aborted && e === signal.reason)) throw e;
  const netBlip = e instanceof ApiError && e.status === 0 && method === 'GET' && isQuietPath(url);
  if (!netBlip && (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || reportableHttpError(e, url))) { try { events.onFail(e, { url, method }); } catch { /* сборщик не мешает */ } }
  throw e;
}
/** Хуки после успешной записи (не GET): кэши данных сбрасываются сами (core/stock-list.js). */
export const writeHooks = [];

const HUMAN = {
  0: 'Нет связи с сервером. Проверьте интернет и повторите.',
  403: 'Недостаточно прав для этого действия.',
  404: 'Запись не найдена — возможно, её уже удалили.',
  413: 'Файл слишком большой.',
  429: 'Слишком много запросов подряд. Подождите минуту.',
  500: 'Сбой на сервере — мы уже знаем, попробуйте ещё раз. Введённое не потеряно.',
  // ЧН (2026-10-23): сервер недоступен или перезапускается (обновление) — ответ не от приложения, а от шлюза
  502: 'Сервер перезапускается или недоступен — подождите минуту и повторите. Введённое не потеряно.',
  503: 'Сервер перезапускается или недоступен — подождите минуту и повторите. Введённое не потеряно.',
  504: 'Сервер не ответил вовремя — подождите минуту и повторите. Введённое не потеряно.',
};

/** Токен подтверждения паролем (ui/confirm-password.js): уходит заголовком X-Confirm-Token в удаление/восстановление, пока действует withConfirm. */
let confirmToken = null;
export function setConfirmToken(token) {
  const scope = requestScope;
  assertScope(scope);
  const grant = token ? { token } : null;
  confirmToken = grant;
  return () => { if (scope === requestScope && confirmToken === grant) confirmToken = null; };
}

async function raw(path, { timeout, signal: callerSignal, readResponse, writeOutcome, ...opts }, token, scope = requestScope) {
  if (scope) assertScope(scope);
  callerSignal?.throwIfAborted();
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = 'Bearer ' + token;
  const isForm = opts.body instanceof FormData;
  if (opts.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  const ctrl = new AbortController();
  const signals = [ctrl.signal, scope?.controller.signal, callerSignal].filter(Boolean);
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  const timer = setTimeout(() => ctrl.abort(), timeout || (isForm ? 120000 : 20000));
  let res;
  try {
    res = await fetch(API + path, { ...opts, headers, body: isForm || opts.body === undefined ? opts.body : JSON.stringify(opts.body), signal });
    if (scope) assertScope(scope);
    signal.throwIfAborted();
    events.onNet(true);
    if (!readResponse) return res;
    const result = await readResponse(res);
    if (scope) assertScope(scope);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (scope) assertScope(scope);
    if (callerSignal?.aborted && signal.reason === callerSignal.reason) throw callerSignal.reason;
    const timedOut = ctrl.signal.aborted && signal.reason === ctrl.signal.reason;
    const bodyLost = res?.ok && error instanceof TypeError;
    if (res && !timedOut && !bodyLost) throw error;
    if (!timedOut) events.onNet(false);
    const unknownWrite = writeOutcome && (bodyLost || (timedOut && (!res || res.ok || res.status >= 500)));
    const e = unknownWrite ? unconfirmedWrite() : new ApiError(timedOut ? 'Сервер не ответил вовремя.' : HUMAN[0], 0);
    if (timedOut) e.timeout = true;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function scopedResult(scope, promise) {
  try { return await promise; }
  finally { assertScope(scope); }
}

async function refreshAccess(scope) {
  assertScope(scope);
  if (!session.refresh) throw new AuthError('Войдите снова', 401);
  scope.refreshing ??= (async () => {
    const j = await raw('/auth/refresh', { method: 'POST', async readResponse(res) {
      // Только отказ токена завершает сеанс.
      if (res.status === 401 || res.status === 403) throw new AuthError('Сессия завершена — войдите снова', 401);
      if (!res.ok) throw await errorOf(res);
      return res.json();
    } }, session.refresh, scope);
    assertScope(scope);
    session.access = j.access;
    if (j.refresh) session.refresh = j.refresh; // скользящий срок: новый refresh на полный срок
  })().finally(() => { scope.refreshing = null; });
  return scope.refreshing;
}

async function recoverSession(scope) {
  try { await refreshAccess(scope); }
  catch (e) {
    assertScope(scope);
    if (e instanceof AuthError) events.onAuthLost();
    throw e;
  }
}

function waitForCaller(promise, signal) {
  if (!signal) return promise;
  let cancel;
  return new Promise((resolve, reject) => {
    cancel = () => reject(signal.reason);
    promise.then(resolve, reject);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  }).finally(() => signal.removeEventListener('abort', cancel));
}

const REAUTHENTICATE = Symbol();
const AUTH_REJECTED = Symbol();
async function readWithRefresh(path, opts, scope) {
  const { readResponse } = opts;
  const first = await raw(path, { ...opts,
    readResponse: res => res.status === 401 && session.refresh ? REAUTHENTICATE : readResponse(res),
  }, session.access, scope);
  if (first !== REAUTHENTICATE) return first;
  opts.signal?.throwIfAborted();
  await waitForCaller(recoverSession(scope), opts.signal);
  return raw(path, opts, session.access, scope);
}

async function errorOf(res) {
  let msg = '';
  let fields = null;
  let errorId = '';
  let data = null;
  try { const j = await res.json(); data = j; msg = Array.isArray(j.message) ? j.message.join('; ') : j.message || ''; fields = j.missing || j.fields || null; errorId = j.errorId || ''; } catch { /* не JSON */ }
  // Сервер отдаёт русские сообщения для 400/409; для прочих — общий понятный текст
  const russian = /[а-яё]/i.test(msg);
  // ЧН: сбой сервера — с кодом, по которому его найдут в журнале; ввод остаётся в форме
  // ОШ2.4: сервер записал сбой в журнал под этим кодом — человеку «мы знаем», а не «сообщите»
  const crash = errorId ? `Сбой на сервере (код ${errorId}) — мы уже знаем, попробуйте ещё раз. Введённое не потеряно.` : '';
  // 400/403/409/422 по-русски — как сказал сервер (нет доступа, чужой склад, раздел закрыт)
  const closed = res.status === 403 && russian && /раздел/i.test(msg) && /закрыт/i.test(msg);
  const fromServer = russian && [400, 403, 409, 422].includes(res.status);
  const err = fromServer ? new ApiError(msg, res.status) : new ApiError(crash || HUMAN[res.status] || HUMAN[500], res.status);
  if (res.status === 429) {
    const now = Date.now(), deadline = rateLimitDeadline(res.headers, now);
    if (deadline !== undefined) { err.retryAt = deadline; err.retryAfter = Math.max(0, deadline - now) / 1000; }
  }
  if (closed) err.sectionClosed = true;
  if (res.status === 400 && Array.isArray(data?.unmatched)) err.data = { unmatched: data.unmatched }; // КМ: договоры с несопоставленными позициями
  if (res.status === 400 && Array.isArray(data?.details)) err.data = { ...(err.data || {}), details: data.details }; // склад: таблица нехватки (need/have/free/lack)
  if (res.status === 409 && ['STOCK_COORDINATE_EXISTS', 'STOCK_COORDINATE_AMBIGUOUS'].includes(data?.code) && Array.isArray(data.details)) {
    err.data = { code: data.code, details: data.details.filter(item => typeof item?.materialId === 'string' && typeof item.name === 'string') };
  }
  if (res.status === 409 && data?.existingInvoiceId) err.data = { ...(err.data || {}), existingInvoiceId: data.existingInvoiceId, existingNo: data.existingNo, existingStatus: data.existingStatus }; // счета: дубль № — выбор в диалоге
  if (res.status === 409 && data?.code === 'INVOICE_NUMBER_EXISTS') err.data = { ...(err.data || {}), code: data.code };
  if (res.status === 400 && Array.isArray(data?.failed)) err.data = { ...(err.data || {}), failed: data.failed }; // Р5: ни один паспорт не собрался
  if (data?.code === 'REASON_REQUIRED') err.data = { ...(err.data || {}), code: 'REASON_REQUIRED' }; // ЗЯ-1: админ обходит запрет — нужна причина
  if (data?.code === 'READ_ONLY') { err.readOnly = true; if (Number(data.retryAfter) > 0) err.retryAfter = Number(data.retryAfter); } // SW-6: идёт переключение сервера, запись на паузе
  if (data?.code === 'STALE') err.stale = true; // C049-1: запись уже изменил другой — перечитать
  if (Array.isArray(fields)) err.fields = fields.map((f) => (typeof f === 'string' ? { key: f } : f)); // ОШ: подсветить поля в форме
  return err;
}

/** «Смотреть как»: любая запись (не GET/HEAD) не уходит на сервер — api, apiFile, confirm, quiet.
 *  toast подгружаем лениво: статический импорт тянет DOM и ломает node --test без браузера. */
function guardViewAsWrite(method = 'GET') {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || !viewAsActive(session.realUser)) return;
  const err = new ApiError(VIEW_AS_BLOCK, 403);
  err.viewAs = true;
  if (typeof document !== 'undefined') {
    import('../ui/kit/toast.js').then((m) => m.toast(VIEW_AS_BLOCK, { tone: 'warn' })).catch(() => {});
  }
  throw err;
}

/** Скачать файл (PDF, ZIP) с сервера и сохранить: имя — из Content-Disposition (filename*). */
export async function apiFile(path, opts = {}) {
  return fileGet(path, opts, requestScope).catch((e) => failed(e, path, opts.method || 'GET', opts.signal));
}
async function fileGet(path, opts, scope) {
  const { blob, name, failed } = await fileFetch(path, opts, scope);
  assertScope(scope);
  opts.signal?.throwIfAborted();
  if (failed.length) opts.onFailed?.(failed); // Р5: часть паспортов не собралась — PDF скачан без них
  assertScope(scope);
  opts.signal?.throwIfAborted();
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  return name;
}
/** Получить файл (PDF) в память без скачивания — для предпросмотра. POST с телом разрешён (предпросмотр КП: в базу не пишет). */
export async function apiBlob(path, opts = {}) {
  return fileFetch(path, opts, requestScope).catch((e) => failed(e, path, opts.method || 'GET', opts.signal));
}
async function fileFetch(path, { query, fallback = 'file', timeout = 180000, method, body, signal }, scope) {
  assertScope(scope);
  guardViewAsWrite(method || 'GET');
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString() : '';
  const headers = method && method !== 'GET' ? { 'Idempotency-Key': newKey() } : undefined;
  return readWithRefresh(path + qs, { timeout, signal, ...(method ? { method, body, headers } : {}), async readResponse(res) {
    if (!res.ok) throw await errorOf(res);
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const name = m ? decodeURIComponent(m[1]) : fallback;
    let failed = []; // Р5: заголовок X-Failed-Passports = encodeURIComponent(JSON [{passportNumber,name,reason}])
    try { const hv = res.headers.get('x-failed-passports'); if (hv) failed = JSON.parse(decodeURIComponent(hv)); } catch { /* заголовок не разобран — PDF всё равно отдаём */ }
    return { blob: await res.blob(), name, failed, headers: res.headers };
  } }, scope);
}

/** Проверка пароля текущего пользователя → токен подтверждения. Неверный пароль (401/403) не выбрасывает из системы. */
export async function confirmPassword(password) {
  const scope = requestScope;
  guardViewAsWrite('POST');
  return raw('/auth/confirm', { method: 'POST', body: { password }, async readResponse(res) {
    if (res.status === 401 || res.status === 403 || res.status === 400) throw new Error('Пароль неверный');
    if (!res.ok) throw await errorOf(res);
    return (parse(await res.text()) || {}).token;
  } }, session.access, scope);
}

/** Запрос к API. path — без /api. body — объект (JSON) или FormData.
 *  «Смотреть как роль»: любой не-GET не уходит на сервер. */
export async function api(path, opts = {}) {
  guardViewAsWrite(opts.method || 'GET');
  const p = call(path, opts, requestScope).catch((e) => failed(e, path, opts.method || 'GET', opts.signal));
  // фон (проверка версий, счётчики, настройки) полоску не показывает — она только для действий человека
  return opts.quiet || isQuietPath(path) || Date.now() < quietUntil ? p : trackLoad(p);
}
/**
 * C049-1: правка записи с версией. Сервер отклонит (409, err.stale), если запись успел изменить другой.
 * Версию своей последней удачной правки помним по id: та же открытая карточка, сохранённая второй раз,
 * не получит ложный конфликт сама от себя. Берём большую из версии записи и запомненной.
 * Версия неизвестна (запись пришла без поля `version`) — не шлём: прежнее поведение, без ложного 409.
 */
const lastVersion = new Map();
export function noteVersion(rec) {
  const id = rec?.id ?? rec?._id;
  if (id != null && Number.isInteger(rec.version)) lastVersion.set(String(id), Math.max(rec.version, lastVersion.get(String(id)) ?? 0));
  return rec;
}
export async function patchVersioned(path, rec, body, opts = {}) {
  const id = String(rec?.id ?? rec?._id ?? '');
  const known = [Number.isInteger(rec?.version) ? rec.version : null, lastVersion.get(id) ?? null].filter((v) => v !== null);
  const send = known.length ? { ...body, version: Math.max(...known) } : body;
  return noteVersion(await api(path, { ...opts, method: 'PATCH', body: send }));
}

/** Фоновые GET, о которых человек не просил: версии данных, счётчики колокольчика и чата, свои настройки. */
const isQuietPath = (path) => isBackgroundPath(path) || /^\/(notifications\/unread|messages\/threads)(\/|$|\?)/.test(path);
/** Обновление экрана из-за чужой правки (live-sync) — без полоски: человек ничего не делал. */
let quietUntil = 0;
export function quietLoadFor(ms = 2500) { quietUntil = Date.now() + ms; }

/** Полоска загрузки сверху: видна, если что-то идёт дольше 150 мс (api-запросы, ленивая загрузка раздела). */
let active = 0;
let barTimer = 0;
let barEl = null;
function barSet(on) {
  if (typeof document === 'undefined') return;
  if (on) {
    if (barTimer || (barEl && barEl.isConnected)) return;
    barTimer = setTimeout(() => {
      barTimer = 0;
      if (!active) return;
      barEl = barEl || Object.assign(document.createElement('div'), { className: 'load-bar', role: 'progressbar' });
      barEl.setAttribute('aria-label', 'Загрузка');
      document.body.append(barEl);
    }, 150);
  } else {
    clearTimeout(barTimer); barTimer = 0;
    if (barEl) barEl.remove();
  }
}
export function trackLoad(p) {
  active++; barSet(true);
  const end = () => { if (--active <= 0) { active = 0; barSet(false); } };
  Promise.resolve(p).then(end, end);
  return p;
}
async function call(path, { method = 'GET', body, query, noWait, fresh, timeout, signal, writeKey }, scope) {
  assertScope(scope);
  signal?.throwIfAborted();
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString() : '';
  // одинаковые GET, пока первый ещё в пути (меню и «Сегодня» просят одни и те же счётчики), — один запрос к серверу;
  // разбор — у каждого свой, чтобы правка ответа одним местом не задела другое
  const url = path + qs;
  if (method !== 'GET') {
    const text = await writeSend(url, method, body, noWait, scope, { timeout, signal, writeKey });
    assertScope(scope);
    signal?.throwIfAborted();
    let out;
    try { out = parse(text); }
    catch (cause) { throw unconfirmedWrite(cause); }
    for (const f of writeHooks) f(path, method);
    assertScope(scope);
    announceChange(path, method, out);
    return out;
  }
  // Чтение после записи не должно ждать ответ GET, начатого до неё.
  if (fresh || signal) return parse(await scopedResult(scope, sendRetry(url, scope, { timeout, signal })));
  const key = timeout === undefined ? url : JSON.stringify([url, timeout]);
  let p = scope.inflight.get(key);
  if (!p) {
    p = sendRetry(url, scope, { timeout }).finally(() => scope.inflight.delete(key));
    scope.inflight.set(key, p);
  }
  return parse(await scopedResult(scope, p));
}
function waitInScope(ms, scope, callerSignal) {
  assertScope(scope);
  const signal = callerSignal ? AbortSignal.any([scope.controller.signal, callerSignal]) : scope.controller.signal;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}
/** SW-6: запись шлёт Idempotency-Key (один на все повторы) и, если сервер на паузе или нет связи, ждёт до 3 минут (core/write-retry.js). Фон — noWait или служебный путь. */
function writeSend(url, method, body, noWait, scope, { timeout, signal, writeKey }) {
  // Только для повторной отправки той же команды. Остальные записи получают новый ключ.
  const key = writeKey || newKey();
  const confirmation = method === 'DELETE' || /\/restore(?:\?|$)/.test(url) ? confirmToken?.token : null;
  const once = () => send(url, { method, body, timeout, signal, key, confirmation }, scope);
  if (noWait || isBackgroundPath(url)) return once();
  return withWriteRetry(once, {
    sleep: ms => waitInScope(ms, scope, signal),
    onStart() { if (++scope.waiters === 1) events.onWait(true, false); },
    onEnd(ok) {
      if (scope.controller.signal.aborted) return;
      scope.restored ||= ok;
      if (--scope.waiters === 0) { events.onWait(false, scope.restored); scope.restored = false; }
    },
  });
}
/** Единое «данные изменились»: после успешной записи (не GET) — dc:changed {path, method}. Слушают main.js (список, счётчики, «Сегодня», кэши) и ui/list.js. */
function announceChange(path, method, result) {
  if (typeof document === 'undefined' || /^\/(auth|meta|client|prefs)(\/|$|\?)|\/me(\/|$|\?)|ui-?prefs/i.test(path)) return;
  document.dispatchEvent(new CustomEvent('dc:changed', { detail: { path, method, result } }));
}
/** А5: GET повторяем до 2 раз (через 0,7 и 2 с) при сбое связи, 502/503/504 — туннель моргнул; запись (POST/PATCH) не повторяем. */
export const RETRY_WAIT = [700, 2000];
export const retryable = (e) => (e?.status === 0 && !e.timeout) || e?.status === 502 || e?.status === 503 || e?.status === 504;
async function sendRetry(url, scope, { timeout, signal }) {
  for (let i = 0; ; i++) {
    try { return await send(url, { method: 'GET', timeout, signal }, scope); } catch (e) {
      signal?.throwIfAborted();
      if (i >= RETRY_WAIT.length || !retryable(e)) throw e;
      await waitInScope(RETRY_WAIT[i], scope, signal);
    }
  }
}
const parse = (text) => (text ? JSON.parse(text) : null);
function unconfirmedWrite(cause) {
  const error = new ApiError('Сервер не подтвердил сохранение.');
  error.writeOutcomeUnknown = true;
  if (cause) error.cause = cause;
  return error;
}

function jwtClaims(token) {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); }
  catch { return null; }
}

/** JWT истекает в ближайшие 30 с (или нет токена). Не разобрался — false: решит ответ сервера. */
function expiresSoon(token) {
  if (!token) return true;
  const exp = jwtClaims(token)?.exp;
  return typeof exp === 'number' && exp * 1000 < Date.now() + 30000;
}

/** Область серверной квитанции — пользователь. Авторизацию проверяет сервер. */
export function clientErrorOwner(token = session.access) {
  const sub = jwtClaims(token)?.sub;
  return typeof sub === 'string' && sub ? sub : null;
}

/** Запрос с продлением входа по 401; тело ответа — текстом (пустое — null). */
async function send(url, { method, body, key, confirmation, timeout, signal }, scope) {
  assertScope(scope);
  signal?.throwIfAborted();
  const headers = key ? { 'Idempotency-Key': key } : undefined;
  if (confirmation) headers['X-Confirm-Token'] = confirmation;
  // срок входа истёк или вот-вот — продлить до запроса, а не после пачки отказов 401 (при открытии их ~20)
  if (session.refresh && expiresSoon(session.access)) await waitForCaller(refreshAccess(scope).catch(() => {}), signal);
  const result = await readWithRefresh(url, { method, body, headers, timeout, signal, writeOutcome: !!key && method !== 'HEAD', async readResponse(res) {
    if (res.status === 401) return AUTH_REJECTED;
    if (!res.ok) throw await errorOf(res);
    return res.status === 204 ? null : res.text();
  } }, scope);
  assertScope(scope);
  signal?.throwIfAborted();
  if (result === AUTH_REJECTED) {
    events.onAuthLost();
    throw new AuthError('Сессия завершена — войдите снова', 401);
  }
  return result;
}

/** Тихая запись без продления входа, хуков и сборщика (ОШ2: отправка ошибки не должна сама порождать ошибки). → HTTP-код. */
export async function apiQuiet(path, body) {
  if (viewAsActive(session.realUser)) return 403; // без toast — тихий канал ошибок
  const res = await raw(path, { method: 'POST', body, timeout: 10000 }, session.access);
  return res.status;
}

/** Тихая доставка отчёта. Проверяем владельца именно того токена, которым уйдёт POST. */
export async function sendClientError(body, owner) {
  const access = session.access;
  if (!owner || clientErrorOwner(access) !== owner || viewAsActive(session.realUser)) return {};
  return raw('/client-errors/events', {
    method: 'POST', body, timeout: 10000,
    async readResponse(res) {
      if (res.status === 429) return { status: 429, retryAt: rateLimitDeadline(res.headers) };
      if (res.status !== 200) return { status: res.status };
      const receipt = await res.json().catch(() => null);
      const recorded = !body.exception || res.headers.get('X-DataCore-Exception') === 'recorded';
      return { status: 200, eventId: recorded && receipt && Object.keys(receipt).length === 1 ? receipt.eventId : undefined };
    },
  }, access, null);
}

export async function login(username, password, remember = true) {
  const scope = requestScope;
  const j = await raw('/auth/login', { method: 'POST', body: { username, password, remember }, async readResponse(res) {
    if (res.status === 401) throw new ApiError('Неверный логин или пароль', 401);
    if (res.status === 429) throw new ApiError('Слишком много попыток входа. Подождите минуту.', 429);
    if (!res.ok) throw await errorOf(res);
    return res.json();
  } }, undefined, scope);
  assertScope(scope);
  replaceSession(j, remember);
  try { localStorage.setItem('dca_last_user', username); } catch { /* приватный режим */ }
  return j.user;
}
