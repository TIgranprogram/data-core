import { apiAddress, authorize, connectApi } from './api.mjs';
import { RULES_VERSION } from './proposal.mjs';
import { arrivalsOf, arrivalFile, IntakeError, lock, openRoot, readJson, saveArrival, uid } from './store.mjs';

const types = new Map([
  ['proposing/MODEL_UNAVAILABLE', 'Локальная модель не ответила при разборе документа.'],
  ['extracting/EXTRACTOR', 'Недоступен обработчик извлечения текста PDF.'],
  ['validating/EXTRACTOR', 'Недоступен обработчик проверки данных PDF.'],
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const bound = (entry, owner, target) => entry?.workflow === 'c171' && entry.reviewOwner === owner && entry.reviewTarget === target;
const valid = event => event && uuid.test(event.eventId) && types.has(event.stage + '/' + event.code)
  && ['pending', 'confirmed'].includes(event.state) && Number.isSafeInteger(event.rulesVersion) && event.rulesVersion >= 0;
const events = entry => Array.isArray(entry.diagnostics) ? entry.diagnostics.filter(valid) : [];

/** Общий lock папки уже удерживает анализатор. Один и тот же отказ этого поступления переживает повтор разбора. */
export async function recordDiagnostic(store, entry, stage, error) {
  if (!(error instanceof IntakeError) || !types.has(stage + '/' + error.code)) return;
  const rows = events(entry);
  if (rows.some(row => row.stage === stage && row.code === error.code)) return;
  entry.diagnostics = [...rows, { eventId: uid(), stage, code: error.code, rulesVersion: RULES_VERSION, caseVersion: 1,
    createdAt: new Date().toISOString(), state: 'pending' }];
  await saveArrival(store, entry);
}

export function diagnosticCounts(entries, owner, target) {
  if (!owner || !target) return;
  const counts = { pending: 0, confirmed: 0 };
  for (const entry of entries) {
    if (bound(entry, owner, target)) for (const event of events(entry)) counts[event.state]++;
  }
  if (counts.pending || counts.confirmed) return counts;
}

async function saveResult(store, arrivalId, owner, target, eventId, result) {
  const release = await lock(store.root);
  try {
    const entry = await readJson(arrivalFile(store, arrivalId));
    if (!bound(entry, owner, target)) return;
    const event = events(entry).find(row => row.eventId === eventId && row.state === 'pending');
    if (!event) return;
    if (result.confirmed) {
      event.state = 'confirmed';
      event.confirmedAt = new Date().toISOString();
      delete event.retryAt;
    } else event.retryAt = result.retryAt;
    await saveArrival(store, entry);
  } finally { await release(); }
}

/** Только диагностика C171. Анализатор получает readOnly API; сеть здесь работает вне блокировки папки. */
export async function sendDiagnostics({ root, apiBase, owner, token, signal }, { connect = connectApi, now = Date.now } = {}) {
  const target = apiAddress(apiBase);
  if (!owner || typeof token !== 'function') throw new IntakeError('AUTH', 'Войдите под владельцем разбора.');
  const store = await openRoot(root, { create: false });
  const entries = (await arrivalsOf(store)).filter(entry => bound(entry, owner, target));
  const pending = entries.flatMap(entry => events(entry).filter(row => row.state === 'pending')
    .map(event => ({ arrivalId: entry.arrivalId, batchId: entry.batchId, event })));
  // Сервер ограничивает частоту всего пользователя. Срок сохраняется между перезапусками.
  if (!pending.length || pending.some(({ event }) => event.retryAt > now())) return { sent: 0 };
  const access = await token();
  const api = connect({ apiBase: target, token: access, signal });
  if ((await authorize(api)).id !== owner) throw new IntakeError('ACTOR', 'Верните учётную запись владельца разбора.');
  let sent = 0;
  for (const { arrivalId, batchId, event } of pending) {
    signal?.throwIfAborted();
    if (await token() !== access) break; // Пульт перепроверяет привязку сессии, папки и адреса.
    const result = await api.diagnosticEvent({
      eventId: event.eventId, kind: 'integration', section: 'document-intake', name: event.code,
      action: event.stage, message: types.get(event.stage + '/' + event.code), version: 'c171-rules-' + event.rulesVersion,
      ...(event.caseVersion === 1 ? { exception: {
        source: event.code === 'MODEL_UNAVAILABLE' ? 'model' : 'pult',
        stage: { proposing: 'model', extracting: 'extract', validating: 'validate' }[event.stage],
        code: event.code, attempts: 1, rulesVersion: String(event.rulesVersion), batchId, arrivalId,
      } } : {}),
    });
    if (result.confirmed || result.retryAt) await saveResult(store, arrivalId, owner, target, event.eventId, result);
    if (!result.confirmed) break;
    sent++;
  }
  return { sent };
}
