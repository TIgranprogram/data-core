/**
 * Сборщик ошибок приложения (ОШ2): сбой → POST /client-errors/events, чтобы причины находить по данным, а не по жалобам.
 *   reportError(err, { kind, action, status, url }) ставит в очередь до 20 записей до отправки.
 *   Одинаковая сигнатура подавляется на 30 с. После обрыва связи, HTTP 429 и 5xx очередь сохраняется.
 *   Повтор при появлении сети, возвращении на вкладку и раз в минуту.
 * Отправляется только описание сбоя (текст, имя, стек, раздел, действие, путь API без query) — **данные форм никогда**.
 * Неудачные API-запросы, включая 4xx, тоже сохраняются с безопасным контекстом. Auth и сам журнал исключены.
 */
import { clientErrorOwner, sendClientError, session } from './api.js';
import { viewAsActive } from './view-as.js';
import { newKey } from './write-retry.js';
import { isFailure } from '../ui/kit/errors.js';
import { currentVersion } from './update-check.js';
import { CONTEXT_MARK, diagnosticHttpMessage, diagnosticPath, diagnosticRoute, errorContext, reportableHttpError, scrubDiagnostic,
  startErrorContext, withoutActionTrace } from './error-context.js';

startErrorContext();

const SAME_MS = 30000;
const QUEUE_MAX = 20;
const LEGACY_KEY = 'dc-client-errors';
const STORE_KEY = 'dc-client-error-events';
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function newEventId() {
  const key = newKey();
  if (uuidV4.test(key)) return key;
  // В HTTP newKey возвращает 16 случайных байтов в hex. Выставляем версию и вариант UUID.
  const variant = (8 | (parseInt(key[16], 16) & 3)).toString(16);
  return key.slice(0, 8) + '-' + key.slice(8, 12) + '-4' + key.slice(13, 16) + '-' + variant + key.slice(17, 20) + '-' + key.slice(20);
}
const last = new Map();     // sig → когда отправлена
let flushing = false;
const originals = new Map(); // Полный контекст видит только породившая вкладка до выхода пользователя.
const privateQueue = [];     // Когда изолированное хранилище браузера недоступно.
let lockDb;
let memoryOnly = false;

// HTTP в локальной сети может работать без Web Locks. Readwrite-транзакции одного
// object store в IndexedDB последовательно запускают короткие изменения localStorage.
function withDatabaseLock(edit) {
  lockDb ??= new Promise((resolve, reject) => {
    const open = indexedDB.open(LEGACY_KEY + '-lock', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('mutex');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return lockDb.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('mutex', 'readwrite');
    let result;
    tx.objectStore('mutex').get(0).onsuccess = () => { result = edit(true); };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
  }), () => edit(false));
}

function readRows(raw) {
  let saved;
  try { saved = JSON.parse(raw || '[]'); } catch { /* испорченный массив */ }
  return Array.isArray(saved) ? saved.filter(row => row && typeof row === 'object').slice(0, QUEUE_MAX).map(withoutActionTrace) : [];
}

function writeRows(key, rows) {
  if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
  else localStorage.removeItem(key);
}

/** Старые вкладки продолжают работать только с прежним ключом. ID пишется до копирования:
 * при остановке между двумя записями миграция находит ту же квитанцию в новой очереди. */
function importLegacy(rows, old) {
  const legacy = readRows(old).map(row => {
    const { localId, claim, ...body } = row;
    const eventId = [row.eventId, localId].find(id => typeof id === 'string' && uuidV4.test(id)) || newEventId();
    return { ...body, eventId };
  });
  writeRows(LEGACY_KEY, legacy);
  const later = [];
  for (const row of legacy) {
    if (rows.some(item => item.eventId === row.eventId)) continue;
    if (rows.length < QUEUE_MAX) rows.push(row);
    else later.push(row);
  }
  writeRows(STORE_KEY, rows);
  writeRows(LEGACY_KEY, later);
}

function changeQueue(change) {
  const edit = shared => {
    if (!shared || memoryOnly) return change(privateQueue);
    let raw, old;
    try {
      raw = localStorage.getItem(STORE_KEY);
      old = localStorage.getItem(LEGACY_KEY);
    } catch { memoryOnly = true; return change(privateQueue); }
    const rows = readRows(raw);
    if (old !== null) importLegacy(rows, old);
    const result = change(rows);
    const next = rows.length ? JSON.stringify(rows) : null;
    if (next !== raw) {
      try {
        if (next === null) localStorage.removeItem(STORE_KEY);
        else localStorage.setItem(STORE_KEY, next);
      } catch (error) {
        memoryOnly = true;
        privateQueue.push(...rows.filter(row => originals.has(row.eventId)));
        throw error; // не отправляем результат операции, которую не удалось сохранить
      }
    }
    return result;
  };
  if (navigator.locks) return navigator.locks.request(LEGACY_KEY, async () => edit(true));
  if (globalThis.indexedDB) return withDatabaseLock(edit);
  return Promise.resolve(edit(false));
}

async function enqueue(body) {
  if (viewAsActive(session.realUser)) return;
  const generation = errorContext.generation;
  const access = session.access;
  const owner = clientErrorOwner(access);
  const first = await changeQueue(rows => {
    for (const id of originals.keys()) if (!rows.some(row => row.eventId === id)) originals.delete(id);
    if (!owner || rows.length >= QUEUE_MAX) return false;
    const eventId = newEventId();
    rows.push({ ...withoutActionTrace(body), eventId, owner });
    if (generation === errorContext.generation) originals.set(eventId, { body, access });
    return rows.filter(row => !row.owner || row.owner === owner).length === 1;
  }).catch(() => false);
  if (first) void flush();
}

errorContext.onClear(() => {
  originals.clear();
  last.clear();
  void changeQueue(() => {}).catch(() => {}); // удаляет след и из записи старого формата
});

const cut = (s, n) => (s == null || s === '' ? undefined : String(s).slice(0, n));
const norm = (s) => String(s || '').replace(/[0-9a-f]{24}/gi, '#').replace(/\d+/g, '#');
// раздел — только имя из адреса, без «?…» (поиск, фильтры, id записи не уходят): #stock?search=… → stock
const sectionNow = () => diagnosticRoute(location.hash).split(' ')[0];
/** Требование пользователя: из текста и стека — query-часть адресов и ключи/токены (Bearer, kppd_, JWT) → «***». */
const scrub = scrubDiagnostic;

export function reportError(err, { kind = 'action', action, status, url } = {}) {
  if (err?.sessionCancelled) return;
  if (!session.access || (!isFailure(err) && !reportableHttpError(err, url))) return;
  if (err && typeof err === 'object') { if (err.reported) return; try { err.reported = true; } catch { /* замороженный объект */ } }
  const st = Number(status ?? err?.status);
  const httpAnswer = st >= 400 && st < 500;
  const frames = httpAnswer ? '' : err?.stack;
  const body = {
    message: cut(diagnosticHttpMessage(err), 500) || '(без текста)',
    name: err?.name ? cut(scrub(err.name), 100) : undefined,
    stack: cut((frames ? cut(scrub(frames), 2100) : '') + CONTEXT_MARK + scrub(errorContext.text(location.hash)), 4000),
    section: cut(scrub(sectionNow()), 60),
    action: cut(scrub(action || ''), 120),
    kind,
    ...(kind === 'unhandled' ? { exception: { source: 'web', stage: 'ui', code: 'WEB_ACTION_FAILED', attempts: 1 } } : {}),
    status: Number.isFinite(st) && st > 0 ? st : undefined,
    url: url ? cut(diagnosticPath(url), 200) : undefined,
    version: cut(currentVersion(), 40),
    ua: cut(navigator.userAgent, 300),
  }; // тело запроса и значения полей — никогда (ОШ2, «Нельзя»)
  const sig = [body.name, norm(body.message), body.section, body.url].join('|');
  const now = Date.now();
  if (now - (last.get(sig) || 0) < SAME_MS) return;
  last.set(sig, now);
  enqueue(body);
}

/** Медленный экран (SPEED-2): первая отрисовка списка дольше 2 с → запись «Медленно: <раздел> <мс> мс», kind=slow. Не чаще раза в 5 минут на раздел. */
const slowAt = new Map();
// буфер замеров запросов по умолчанию 250: 100 фото в списке его заполняют, и в «Медленно» не попадало ни одного запроса
try { performance.setResourceTimingBufferSize(2000); } catch { /* старый браузер — как было */ }
/** Самые долгие запросы за время замера: всего / очередь браузера / ожидание ответа. Только путь, без query. */
export function slowDetail(entries, since) {
  const path = (u) => { try { return diagnosticPath(new URL(u, location.origin).pathname); } catch { return '?'; } };
  const all = entries.filter((e) => e.responseEnd >= since);
  // картинки — одной строкой (их десятки, они вытесняли запросы данных), запросы — по одному
  const imgs = all.filter((e) => e.initiatorType === 'img');
  const rows = all.filter((e) => e.initiatorType !== 'img').sort((a, b) => b.duration - a.duration).slice(0, 8)
    .map((e) => `${Math.round(e.duration)} мс · очередь ${Math.round(Math.max(0, e.requestStart - e.startTime))} · ответ ${Math.round(Math.max(0, e.responseStart - e.requestStart))} · ${path(e.name)}`);
  if (imgs.length) rows.push(`картинок ${imgs.length} · последняя пришла через ${Math.round(Math.max(...imgs.map((e) => e.responseEnd)) - since)} мс · самая долгая ${Math.round(Math.max(...imgs.map((e) => e.duration)))} мс`);
  return rows.join('\n');
}
export function reportSlow(ms, since = 0) {
  if (!session.access) return;
  const section = sectionNow();
  const now = Date.now();
  if (now - (slowAt.get(section) || 0) < 300000) return;
  slowAt.set(section, now);
  const body = { message: `Медленно: ${section} ${Math.round(ms)} мс`, name: 'SlowScreen', stack: cut(scrub(slowDetail(performance.getEntriesByType('resource'), since)), 4000), section: cut(section, 60), action: 'открыть экран', kind: 'slow', version: cut(currentVersion(), 40), ua: cut(navigator.userAgent, 300) };
  enqueue(body);
}

/** В HTTPS браузер освобождает блокировку доставки при закрытии вкладки.
 * В режиме IndexedDB захват записи истекает при отсутствии ответа: HTTP-таймаут транспорта 10 с. */
async function deliver() {
  const awaitingCaseSupport = new Set();
  while (session.access && !viewAsActive(session.realUser) && navigator.onLine !== false) {
    const owner = clientErrorOwner();
    if (!owner) return;
    const head = await changeQueue(rows => {
      const row = rows.find(item => (!item.owner || item.owner === owner) && !awaitingCaseSupport.has(item.eventId));
      if (!row || row.claim?.until > Date.now() || row.retryAt > Date.now()) return;
      row.owner ??= owner; // В старых записях владелец отсутствовал. Закрепляем до первого POST.
      if (!navigator.locks) row.claim = { id: newKey(), until: Date.now() + 60000 };
      return { ...row };
    });
    if (!head) return;
    const { eventId, owner: ownerId, claim, retryAt, ...storedBody } = head;
    const original = originals.get(eventId);
    const body = original?.access === session.access ? original.body : withoutActionTrace(storedBody);
    let response;
    try { response = await sendClientError({ ...body, eventId }, ownerId); }
    catch { /* оставляем исходный UUID на случай потери ответа после записи */ }
    const confirmed = response?.status === 200 && response.eventId === eventId;
    const rejected = (response?.status === 400 && !body.exception) || response?.status === 403;
    await changeQueue(rows => {
      const i = rows.findIndex(row => row.eventId === eventId && row.owner === ownerId);
      if (i < 0 || rows[i].claim?.id !== claim?.id) return;
      if (confirmed || rejected) { rows.splice(i, 1); originals.delete(eventId); }
      else {
        delete rows[i].claim;
        if (response?.retryAt) rows[i].retryAt = response.retryAt;
      }
    });
    if (!confirmed && !rejected) {
      if (body.exception && [400, 200].includes(response?.status)) awaitingCaseSupport.add(eventId);
      else return;
    }
  }
}

async function flush() {
  if (flushing || !session.access || navigator.onLine === false) return;
  flushing = true;
  try {
    if (navigator.locks) {
      await navigator.locks.request(LEGACY_KEY + '-delivery', deliver);
    } else await deliver();
  } catch { /* журнал не прерывает основную работу приложения */ }
  finally { flushing = false; }
}
// сторож мусора на экране (core/garbage.js) → в журнал ошибок сайта; status 0 — чтобы isFailure принял русский текст
window.addEventListener('dc-garbage', (ev) => { const e = new Error(String(ev.detail)); e.name = 'GarbageText'; e.status = 0; reportError(e, { kind: 'garbage' }); });
window.addEventListener('online', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
setInterval(flush, 60000);
