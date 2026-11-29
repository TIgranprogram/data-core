/**
 * Сборщик ошибок приложения (ОШ2): сбой → POST /client-errors, чтобы причины находить по данным, а не по жалобам.
 *   reportError(err, { kind, action, status, url }) ставит в очередь до 20 записей до отправки.
 *   Одинаковая сигнатура подавляется на 30 с. После обрыва связи, HTTP 429 и 5xx очередь сохраняется.
 *   Повтор при появлении сети, возвращении на вкладку и раз в минуту.
 * Отправляется только описание сбоя (текст, имя, стек, раздел, действие, путь API без query) — **данные форм никогда**.
 * Неудачные API-запросы, включая 4xx, тоже сохраняются с безопасным контекстом. Auth и сам журнал исключены.
 */
import { apiQuiet, session } from './api.js';
import { viewAsActive } from './view-as.js';
import { newKey } from './write-retry.js';
import { isFailure } from '../ui/kit/errors.js';
import { currentVersion } from './update-check.js';
import { CONTEXT_MARK, diagnosticHttpMessage, diagnosticPath, diagnosticRoute, errorContext, reportableHttpError, scrubDiagnostic,
  startErrorContext, withoutActionTrace } from './error-context.js';

startErrorContext();

const SAME_MS = 30000;
const QUEUE_MAX = 20;
const STORE_KEY = 'dc-client-errors';
let off = false;            // сервер без /client-errors — молчим до перезагрузки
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
    const open = indexedDB.open(STORE_KEY + '-lock', 1);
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

function changeQueue(change) {
  const edit = shared => {
    if (!shared || memoryOnly) return change(privateQueue);
    let raw;
    try { raw = localStorage.getItem(STORE_KEY); } catch { memoryOnly = true; return change(privateQueue); }
    let saved;
    try { saved = JSON.parse(raw || '[]'); } catch { /* испорченный старый массив */ }
    const rows = Array.isArray(saved) ? saved.filter(row => row && typeof row === 'object').slice(0, QUEUE_MAX).map(withoutActionTrace) : [];
    const result = change(rows);
    const next = rows.length ? JSON.stringify(rows) : null;
    if (next !== raw) {
      try {
        if (next === null) localStorage.removeItem(STORE_KEY);
        else localStorage.setItem(STORE_KEY, next);
      } catch {
        memoryOnly = true;
        privateQueue.push(...rows.filter(row => originals.has(row.localId)));
      }
    }
    return result;
  };
  if (navigator.locks) return navigator.locks.request(STORE_KEY, () => edit(true));
  if (globalThis.indexedDB) return withDatabaseLock(edit);
  return Promise.resolve(edit(false));
}

async function enqueue(body) {
  if (viewAsActive(session.realUser)) return;
  const generation = errorContext.generation;
  const access = session.access;
  const first = await changeQueue(rows => {
    for (const id of originals.keys()) if (!rows.some(row => row.localId === id)) originals.delete(id);
    if (off || rows.length >= QUEUE_MAX) return false;
    const localId = newKey();
    rows.push({ ...withoutActionTrace(body), localId });
    if (generation === errorContext.generation) originals.set(localId, { body, access });
    return rows.length === 1;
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
  if (off || !session.access || (!isFailure(err) && !reportableHttpError(err, url))) return;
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
  if (off || !session.access) return;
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
  while (session.access && !viewAsActive(session.realUser) && navigator.onLine !== false) {
    const head = await changeQueue(rows => {
      const row = rows[0];
      if (!row || row.claim?.until > Date.now()) return;
      row.localId ??= newKey(); // старый массив с обычными телами отчётов
      if (!navigator.locks) row.claim = { id: newKey(), until: Date.now() + 60000 };
      return { ...row };
    });
    if (!head) return;
    const { localId, claim, ...storedBody } = head;
    let status;
    if (session.access && !viewAsActive(session.realUser)) {
      const original = originals.get(localId);
      const body = original?.access === session.access ? original.body : withoutActionTrace(storedBody);
      try { status = await apiQuiet('/client-errors', body); }
      catch { /* оставляем запись для следующего online/таймера */ }
    }
    const retry = status == null || status === 429 || status >= 500;
    await changeQueue(rows => {
      const current = rows[0];
      if (current?.localId !== localId || current.claim?.id !== claim?.id) return;
      if (status === 404) { off = true; rows.length = 0; originals.clear(); }
      else if (retry) delete current.claim;
      else { rows.shift(); originals.delete(localId); }
    });
    if (retry || off) return;
  }
}

async function flush() {
  if (flushing || off || !session.access || navigator.onLine === false) return;
  flushing = true;
  try {
    if (navigator.locks) {
      await navigator.locks.request(STORE_KEY + '-delivery', deliver);
    } else await deliver();
  } catch { /* журнал не прерывает основную работу приложения */ }
  finally { flushing = false; }
}
// сторож мусора на экране (core/garbage.js) → в журнал ошибок сайта; status 0 — чтобы isFailure принял русский текст
window.addEventListener('dc-garbage', (ev) => { const e = new Error(String(ev.detail)); e.name = 'GarbageText'; e.status = 0; reportError(e, { kind: 'garbage' }); });
window.addEventListener('online', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
setInterval(flush, 60000);
