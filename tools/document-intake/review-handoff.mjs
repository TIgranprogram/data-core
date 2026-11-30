import path from 'node:path';
import { apiAddress, authorize, findAutomaticDuplicate, connectApi } from './api.mjs';
import { maxGroups, readMaxReceipt, receiptGroups } from './max-origin-date.mjs';
import { IntakeError, arrivalsOf, exists, jsonAtomic, lock, openRoot, readJson, readOriginal, sha256 } from './store.mjs';

const digest = /^[a-f0-9]{64}$/;
const originalName = /^MAX-[a-f0-9]{16}-/i;
const casesEndpoint = '/supply/document-review/cases';
const inputFields = new Set(['source', 'sourceKey', 'sourceGroups', 'kind', 'reason', 'supplier', 'order', 'number', 'date']);
const groupCodes = new Set(maxGroups.values());
const kinds = new Set(['invoice', 'contract', 'other', 'unknown']);
const reasons = new Set(['identify', 'duplicate', 'payment', 'receipt', 'allocation', 'conflict']);

/** Источник MAX устанавливает квитанция загрузчика, имя только предупреждает о потерянной квитанции. */
export async function maxOrigin(store, entry, size) {
  if (!digest.test(entry.hash)) return null;
  const folder = path.join(store.root, '.max-invoices');
  const directory = await exists(folder);
  const unknown = originalName.test(entry.name) ? 'uncertain' : null;
  if (!directory) return unknown;
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new IntakeError('JOURNAL', 'Каталог квитанций MAX не читается.');
  const file = path.join(folder, entry.hash + '.json');
  const stat = await exists(file);
  if (!stat) return unknown;
  if (!stat.isFile() || stat.isSymbolicLink()) return 'uncertain';
  const receipt = await readJson(file);
  return typeof receipt?.name === 'string' && receipt.name.trim() && Number.isSafeInteger(receipt.size)
    && receipt.size > 0 && (size === undefined || receipt.size === size) ? 'max' : 'uncertain';
}

function receiptFile(store, hash, owner, target) {
  return path.join(store.root, '.intake', 'case-' + sha256(JSON.stringify([owner, target, hash])) + '.json');
}

export async function handoffReceipt(store, hash, owner, target) {
  if (!digest.test(hash) || !owner || !target) return null;
  const saved = await readJson(receiptFile(store, hash, owner, target));
  if (saved) {
    const input = saved.input;
    if (saved.owner !== owner || saved.target !== target || input?.sourceKey !== hash
      || !['pending', 'sent'].includes(saved.state) || !['max', 'pult'].includes(input.source)
      || !kinds.has(input.kind) || !reasons.has(input.reason) || Object.keys(input).some(key => !inputFields.has(key))
      || (input.sourceGroups !== undefined && (input.source !== 'max' || !Array.isArray(input.sourceGroups) || !input.sourceGroups.length
        || input.sourceGroups.length > groupCodes.size || new Set(input.sourceGroups).size !== input.sourceGroups.length || input.sourceGroups.some(code => !groupCodes.has(code))))
      || (input.supplier !== undefined && !safeField(input.supplier, 200)) || (input.order !== undefined && !safeField(input.order, 200))
      || (input.number !== undefined && !safeField(input.number, 100))
      || (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date))
      || (saved.state === 'sent' && !/^[a-f0-9]{24}$/i.test(saved.id))) {
      throw new IntakeError('JOURNAL', 'Не подтверждена квитанция разбора.');
    }
  }
  return saved;
}

const safeField = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f]/u.test(value) ? value.trim() : undefined;
function confirmedOrder(invoice) {
  if (invoice?.partial !== false || !Array.isArray(invoice.requests) || invoice.requests.some(line => !line || typeof line !== 'object')) return undefined;
  const lines = invoice.requests.filter(line => !line.deletedAt && line.status !== 'cancelled');
  const first = lines[0], number = safeField(first?.productionNo, 200);
  if (!number || !/^[a-f0-9]{24}$/i.test(first.salesOrderId)) return undefined;
  return lines.every(line => line.invoiceId === (invoice.id ?? invoice._id) && line.hasOrder === true
    && line.salesOrderId === first.salesOrderId && safeField(line.productionNo, 200) === number) ? number : undefined;
}
function nextInvoiceReason(invoice, gross) {
  if (!invoice) return 'payment';
  if (invoice.partial !== false || invoice.reconciliationRequired || invoice.paymentState === 'reconciliation') return 'conflict';
  const lines = Array.isArray(invoice.requests) ? invoice.requests.filter(line => line && !line.deletedAt && line.status !== 'cancelled') : [];
  if (lines.some(line => line.invoiceId && line.invoiceId !== (invoice.id ?? invoice._id))) return 'conflict';
  if (invoice.paymentState !== 'paid' || invoice.requiresPaymentDate) return 'payment';
  if (invoice.reconciliationRequired !== false || invoice.currency !== 'RUB' || invoice.balanceDue !== 0 || invoice.sourceBalance !== 0
    || invoice.balanceEstimated || gross <= 0 || invoice.sourcePaidAmount !== gross || invoice.paidAmount !== gross) return 'conflict';
  return lines.length && lines.every(line => line.invoiceId === (invoice.id ?? invoice._id) && line.status === 'received') ? 'allocation' : 'receipt';
}
async function caseInput(entry, draft, origin, api, bytes) {
  const type = draft?.route?.kind || draft?.kind;
  const kind = ['supplier_invoice', 'customer_invoice'].includes(type) ? 'invoice' :
    ['contract','amendment'].includes(type) ? 'contract' : type && type !== 'unknown' ? 'other' : 'unknown';
  // Берём только подтверждённые поля маршрута/предложения. Заметка или ответ в чате не меняют факт оплаты.
  const facts = bytes && (draft?.route?.document || draft?.proposal);
  const supplier = facts && kind === 'invoice' && type === 'supplier_invoice' ? safeField((draft?.route?.parties?.seller || draft?.proposal?.seller)?.name, 200) : undefined;
  const number = safeField(facts?.number, 100);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(facts?.date) ? facts.date : undefined;
  let reason = 'conflict', order;
  if (origin !== 'uncertain' && !entry.sourceMismatch && !entry.reviewIssue && bytes) {
    if (kind === 'unknown') reason = 'identify';
    if (type === 'acceptance') reason = 'allocation';
    const routeOnly = draft?.route?.handler && draft?.issues?.every(issue => issue.code === 'ROUTE_REVIEW');
    if (origin === 'max' && type === 'supplier_invoice' && facts && (!draft?.issues?.length || routeOnly) && !draft?.proposal?.revision) {
      reason = 'duplicate';
      if (!draft.sendStarted && draft.proposal?.kind === 'supplier_invoice' && /[\p{L}\p{N}]/u.test(number || '') && date && Number.isFinite(draft.proposal.gross)
        && draft.parties?.supplierId && draft.parties?.payerCompanyId) {
        try {
          const matched = await findAutomaticDuplicate(api, { hash: entry.hash, proposal: draft.proposal, parties: draft.parties, bytes });
          reason = nextInvoiceReason(matched, draft.proposal.gross);
          order = confirmedOrder(matched);
        } catch (error) { if (!(error instanceof IntakeError) || error.code !== 'QUESTION') throw error; }
      }
    }
  }
  return { source: origin === 'max' ? 'max' : 'pult', sourceKey: entry.hash, kind, reason,
    ...(supplier && { supplier }), ...(order && { order }), ...(number && { number }), ...(date && { date }) };
}

/** Сохранённый запрос повторяется целиком. Квитанция учитывает правки состояния карточки на сайте. */
export async function sendReviewCases(options, dependencies = {}) {
  const store = await openRoot(options.root, {create: false});
  const release = await lock(store.root);
  try {
    const { reviewStatus, readArrivalDraft } = await import('./analysis.mjs');
    const target = apiAddress(options.apiBase);
    const api = (dependencies.connect || connectApi)(options);
    if (!options.owner) throw new IntakeError('AUTH', 'Войдите под владельцем разбора.');
    // На обычной локальной проверке при отсутствии поступлений MAX даже подключение к API не требуется.
    if (options.maxOnly && !(await exists(path.join(store.root, '.max-invoices')))) return { sent: 0, problems: [] };
    const report = await reviewStatus({ root: store.root, owner: options.owner, target, collapseCopies: true });
    const entries = new Map((await arrivalsOf(store)).map(entry => [entry.arrivalId, entry]));
    let sent = 0, actor;
    const problems = [];
    const exempt = new Set(options.exempt || []);
    const included = options.includeHashes && new Set(options.includeHashes);
    const conflicts = new Set(options.conflictingHashes || []);
    for (const row of report.items) {
      options.signal?.throwIfAborted();
      if (exempt.has(row.hash) || row.maxAccounting || (included && !included.has(row.hash))) continue;
      if (!['checked','question','sending'].includes(row.state) || !digest.test(row.hash) || row.caseHandoff === 'sent') continue;
      const entry = entries.get(row.arrivalId);
      if (!entry || (entry.reviewOwner && entry.reviewOwner !== options.owner) || (entry.reviewTarget && entry.reviewTarget !== target)) continue;
      try {
        let saved = await handoffReceipt(store, row.hash, options.owner, target);
        if (saved?.state === 'sent') continue;
        let origin = saved ? saved.input.source : await maxOrigin(store, entry);
        if (!saved && !origin && (options.maxOnly || row.state !== 'question')) continue;
        if (options.maxOnly && saved && origin !== 'max') continue;
        actor ??= await authorize(api);
        if (actor.id !== options.owner) throw new IntakeError('ACTOR', 'Верните учётную запись владельца разбора.');
        const file = receiptFile(store, row.hash, options.owner, target);
        if (!saved) {
          let bytes;
          try {
            bytes = await readOriginal(store, entry);
            if (sha256(bytes) !== row.hash) throw new IntakeError('ORIGINAL', 'Исходный файл изменился.');
            origin = await maxOrigin(store, entry, bytes.length);
          } catch (error) {
            if (!(error instanceof IntakeError) || error.code !== 'ORIGINAL') throw error;
            bytes = null;
          }
          const draft = entry.sourceMismatch ? null : await readArrivalDraft(store, entry);
          if (draft && (draft.owner !== actor.id || draft.target !== target)) throw new IntakeError('ACTOR', 'Документ относится к другому владельцу или контуру.');
          if (!draft && (entry.reviewOwner !== actor.id || entry.reviewTarget !== target)) throw new IntakeError('ACTOR', 'Не подтверждена принадлежность поступления.');
          saved = { owner: actor.id, target, state: 'pending', input: await caseInput(entry, draft, origin, api, bytes) };
          if (conflicts.has(row.hash) && saved.input.kind === 'invoice') saved.input.reason = 'conflict';
          if (origin === 'max') {
            const groups = receiptGroups(await readMaxReceipt(store, entry.hash));
            if (groups.length) saved.input.sourceGroups = groups;
          }
          await jsonAtomic(file, saved);
        }
        const result = await api.post(casesEndpoint, saved.input);
        if (!/^[a-f0-9]{24}$/i.test(result?.id) || result.source !== saved.input.source || result.sourceKey !== row.hash || !Number.isSafeInteger(result.revision) || result.revision < 1) {
          throw new IntakeError('API_UNAVAILABLE', 'Сайт не подтвердил поступление в «Разбор документов». Повторите передачу.');
        }
        await jsonAtomic(file, { ...saved, state: 'sent', id: result.id });
        sent++;
      } catch (error) {
        options.signal?.throwIfAborted();
        if (['AUTH','ACTOR','CONTOUR','ABORTED','API_UNAVAILABLE'].includes(error.code)) throw error;
        problems.push({ name: row.name, message: error instanceof IntakeError ? error.message : 'Не удалось проверить поступление.' });
      }
    }
    return { sent, problems };
  } finally { await release(); }
}
