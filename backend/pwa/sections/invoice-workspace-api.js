import { api } from '../core/api.js';
import { assertOperation } from './invoice-workspace-state.js';

export const getInvoice = (id, opts) => api(`/supply/invoices/${id}`, opts);
export function getInvoiceBasketOrder({ basketContext }) {
  if (basketContext?.kind !== 'order') return Promise.resolve(null);
  const { basketId, operationId } = basketContext;
  return api('/supply/baskets/' + encodeURIComponent(basketId) + '/orders/' + encodeURIComponent(operationId));
}
/** Переместить счёт в корзину. Сервер проверяет оплату, приёмку и видимость всех строк. */
export const deleteInvoice = (id) => api(`/supply/invoices/${id}`, { noWait: true, method: 'DELETE' });
export const getPayers = () => api('/incomes/lookups').then((r) => (r.companies || []).map((c) => ({ value: String(c.id), label: c.name })));
export const getSuppliers = () => api('/partners', { query: { type: 'supplier', limit: 500 } });
export const getContracts = (supplierId) => supplierId ? api('/supply/contracts', { query: { supplierId, limit: 100, status: 'active' } }).then((r) => r.items || []) : Promise.resolve([]);
/** total относится к исходной выборке, а не к отфильтрованным непривязанным строкам. */
export async function getCandidates(invoice, { page = 1, q = '', limit = 50, freeDraft = false } = {}) {
  const stages = freeDraft ? { status: 'requested', excludeBaskets: 1 } : { status: 'requested,ordered,paid,in_progress' };
  const result = await api('/supply/requests', { query: { ...stages, ...(invoice.supplierId ? { supplierId: String(invoice.supplierId) } : {}), page, limit, ...(q ? { search: q } : {}) } });
  return { ...result, page, limit, items: (result.items || []).filter((r) => !r.invoiceId && !r.deletedAt) };
}
/**
 * Заявки того же поставщика, которые уже лежат в ДРУГОМ счёте (ещё не приняты): их можно перенести сюда.
 * У каждой — `from` (счёт-источник: id, no, status) для подписи и проверки «оплачен — не переносим».
 */
export async function getBusyRequests(invoice, { q = '', limit = 80 } = {}) {
  const result = await api('/supply/requests', { query: { status: 'ordered',
    ...(invoice.supplierId ? { supplierId: String(invoice.supplierId) } : {}), page: 1, limit, ...(q ? { search: q } : {}) } });
  return (result.items || []).filter(row => row.invoiceId && String(row.invoiceId) !== String(invoice.id) && !row.deletedAt)
    .map(row => ({ ...row, from: { id: String(row.invoiceId), no: row.invoiceNo || null, status: row.invoiceStatus || null } }));
}
/** Одна команда = один write. Здесь нет GET после write, повтора, merge, toast или маршрутизации. */
export function writeInvoice(invoice, rights, operation, body = {}, lineId) {
  assertOperation(invoice, rights, operation, lineId);
  const base = `/supply/invoices/${invoice.id}`;
  const query = invoice._draftLines ? { draftVersion: Number(invoice.version ?? 0) } : undefined;
  if (operation === 'undated' || operation === 'revokeUndated') return api(`${base}/undated-payment${operation === 'revokeUndated' ? '/revoke' : ''}`, { noWait: true, method: 'POST', body });
  if (operation === 'payment') return api(`${base}/payments`, { noWait: true, method: 'POST', body });
  if (operation === 'correctSupplier') return api(`${base}/correct-supplier`, { noWait: true, method: 'POST', body });
  if (operation === 'attach' || operation === 'meta' || operation === 'delivery') return api(base, { noWait: true, method: 'PATCH', body });
  if (operation === 'line') return api(`${base}/lines/${lineId}`, { noWait: true, method: 'PATCH', body, query });
  if (operation === 'add') return api(`${base}/requests`, { noWait: true, method: 'POST', body, query });
  if (operation === 'remove') return api(`${base}/lines/${lineId}`, { noWait: true, method: 'DELETE', query });
  if (operation === 'issue') return api(base, { noWait: true, method: 'PATCH', body: { issue: true } });
  return api(`${base}/${operation}`, { noWait: true, method: 'POST', body });
}
// Пересчёт итога тоже может поднять версию. Сверяем ответ записи с перечитанным счётом,
// а остальные строки — с теми, которые пользователь видел до записи.
function checkAmountWrite(before, result, after, lineId) {
  const version = result?.invoice?.version;
  const rows = new Map((after.requests || []).map(row => [row.id, row]));
  const unchanged = ['id', 'status', 'supplierId', 'payerCompanyId', 'currency', 'vatMode', 'vatRate', 'receiptBoundaryAt'];
  const sameRows = before.requests.length === rows.size && before.requests.every(original => {
    const row = rows.get(original.id);
    return row && ['qty', 'status', 'deletedAt', 'unit', 'materialId', 'article', 'title'].every(key => row[key] === original[key])
      && (row.id === lineId || (row.lineAmount ?? row.priceHint) === (original.lineAmount ?? original.priceHint));
  });
  if (!Number.isSafeInteger(version) || version <= Number(before.version ?? 0) || version !== after.version
    || !unchanged.every(key => before[key] === after[key]) || !sameRows) {
    throw new Error('Счёт изменился во время сохранения.');
  }
}

/** Пакет сохраняется прежним контрактом по одной строке. При неизвестном исходе не повторяем записи. */
export async function writeInvoiceAmounts(invoice, rights, changes) {
  let fresh = invoice, saved = 0;
  try {
    for (const { lineId, body } of changes) {
      const result = await writeInvoice(fresh, rights, 'line', { ...body, version: Number(fresh.version ?? 0) }, lineId);
      saved++;
      const next = await getInvoice(invoice.id);
      checkAmountWrite(fresh, result, next, lineId);
      fresh = { ...next, _draftLines: invoice._draftLines };
    }
    return fresh;
  } catch (error) {
    if (saved) {
      const partial = new Error(`Запись прервалась после ${saved} из ${changes.length} строк. ${error.message || ''} Обновите счёт и сверьте сохранённые суммы. Повторная отправка этой формы заблокирована.`);
      partial.partialAmounts = true;
      throw partial;
    }
    throw error;
  }
}
