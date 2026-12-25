import { BadRequestException } from '@nestjs/common';
import { legalHash } from '../../common/legal/legal-utils';
import { parseList } from '../../common/list-query';
import type { SupplyImportQueryDto, SupplyImportItemDto } from './dto-supply-imports';
import type { FinancialRecord } from './invoice-financials';
import { businessKey, classifiedInvoice, compareImport, historicalVatCheck, inputIssue, invoiceKey, sourceFacts, type ImportInvoice } from './supply-imports-match';
import { completeKinds, originalIssue } from './supply-imports-original';
import { MAX_HISTORY_LOCK } from './supply-max-history';
import type { SupplyImport } from './supply-imports.schema';

type Origin = {
  maxHistory?: boolean; canConfirmHistory?: boolean;
  source: string; group?: string; importedAt: Date; fileName?: string;
  history: { date: Date; result: string; actor?: string; actorName?: string; kinds?: string[] }[];
  periodFrom?: string; periodTo?: string;
  originalVat?: { mode: string; rate: number; amount: number };
};
// При копировании строки сохраняем ключ для отбора, но не публикуем ID в обычном журнале.
const supplierKey = Symbol('importSupplier');
function supplierText(text?: string) {
  return (text || '').toLowerCase().replace(/["«»„“”‟]/gu, '').replace(/\s+/gu, ' ').trim();
}

export type Entry = Origin & {
  [supplierKey]?: string;
  reviewSources?: Entry[];
  pendingMaxOrder?: boolean; sourceId?: string; sha256?: string; supplierId?: string;
  id: string; version: string; result: string; reason?: string; linkable?: boolean; retryable?: boolean; historicalLinkable?: boolean;
  invoiceId?: string; existing?: ImportInvoice; existingInvoiceId?: string; companyId?: string; companyName?: string;
  supplierName?: string; number?: string; date?: string; receipt?: string; payment?: string;
  amount?: number | null; currency?: string; lines?: unknown[]; vatAmount?: number | null;
  canClassify?: boolean; canArchiveOriginal?: boolean; archivedOriginal?: boolean;
  archivedOriginalId?: string; historicalReceived?: boolean;
};
type Confirmed = ImportInvoice & Origin & { [supplierKey]?: string; result: string; pendingMaxOrder?: boolean };
export function newImportViews() {
  return { all: [] as Confirmed[], review: [] as Entry[], duplicates: [] as Entry[], log: [] as Entry[],
    maxSources: new Map<string, { id: string; version: string }[]>() };
}
export type ImportViews = ReturnType<typeof newImportViews>;

export function nativeImport(views: ImportViews, inv: FinancialRecord, current: ImportInvoice) {
  const importedAt = inv.createdAt as Date;
  const reason = current.reason;
  const result = reason ? 'На сверку' : 'Загружен по квитанции';
  const item = { ...current, [supplierKey]: String(inv.supplierId), reason, importedAt, source: 'C169', result, history: [{ date: importedAt, result, actor: inv.createdBy ? String(inv.createdBy) : undefined }] };
  views.log.push(item);
  if (reason) views.review.push({ ...item, existingInvoiceId: current.id });
  else views.all.push({ ...item });
}

function indexBy<T>(items: T[], key: (row: T) => string | undefined) {
  const index = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    const values = index.get(k) || [];
    values.push(item);
    index.set(k, values);
  }
  return index;
}

/** Появления одного файла сохраняем в журнале. Любая неоднозначность запрещает привязку. */
export function addQueue(views: ImportViews, queue: SupplyImport[], invoices: FinancialRecord[],
  available: Map<string, ImportInvoice>, companies: Map<string, string>, suppliers: Map<string, string>,
  allowUnmatched: boolean, photoHashes: Map<string, string>, canConfirm = false,
  unavailableHashes = new Set<string>(), unavailableKeys = new Set<string>(), auditMax = false, orderCandidates = new Set<string>()) {
  const native = new Map([...views.all, ...views.review].filter(x => orderCandidates.has(x.id)).map(x => [x.id, x]));
  // Связь с оригиналом сохраняется и после решения о закупке.
  const receipts = new Map(views.review.filter(x => x.source === 'C169' && x.invoiceId === x.id).map(x => [x.id, x]));
  const byKey = indexBy(invoices, invoiceKey);
  const byIntakeKey = indexBy(invoices, inv => inv.intakeBusinessKey);
  const byId = new Map(invoices.map(inv => [String(inv._id), inv]));
  const hashes = (inv: FinancialRecord) => new Set<string>([inv.intakeSourceSha256,
    ...(inv.fileIds || []).map((id: unknown) => photoHashes.get(String(id)))].filter(Boolean));
  const byFile = indexBy(invoices.flatMap(inv => [...hashes(inv)].map(sha => ({ sha, inv }))), x => x.sha);
  const sameFile = indexBy(queue, q => q.input.sha256);
  const sameKey = indexBy(queue, q => q.businessKey);
  const facts = new Map<SupplyImport, string>();
  const classified = new Map<SupplyImport, string>();
  const fingerprint = (q: SupplyImport) => {
    if (!facts.has(q)) facts.set(q, sourceFacts(q.input));
    return facts.get(q);
  };
  const categories = (q: SupplyImport) => {
    if (q.kinds && !classified.has(q)) classified.set(q, sourceFacts(q.input, q.kinds));
    return classified.get(q);
  };
  for (const q of queue) {
    const d = q.input;
    const key = businessKey(d);
    const candidates = new Set([...(byKey.get(key || '') || []), ...(byIntakeKey.get(key || '') || []),
      ...(byFile.get(d.sha256 || '') || []).map(x => x.inv)]);
    const linked = byId.get(String(q.invoiceId));
    // После смены плательщика прежняя запись очереди не должна открывать историю чужого счёта.
    if (q.invoiceId && (!linked || String(linked.payerCompanyId) !== d.companyId)) continue;
    if (linked) candidates.add(linked);
    const [inv] = candidates;
    const snapshot = inv && available.get(String(inv._id));
    const current = snapshot && classifiedInvoice(d, snapshot, q.kinds);
    // У уже сохранённого оригинала администратор должен видеть конфликт даже
    // с пустым счётом. Никаких реквизитов недоступного счёта не возвращаем.
    const inaccessible = [...candidates].some(x => !x.deletedAt && !available.has(String(x._id)));
    if (inaccessible && !(canConfirm && q.archivedOriginal)) continue;
    if (!allowUnmatched && (!current || candidates.size > 1 || !d.companyId)) continue;
    const peers = new Set([...(sameFile.get(d.sha256 || '') || []), ...(sameKey.get(key || '') || [])]);
    peers.delete(q);
    const peersList = [...peers];
    const choices = new Set([q, ...peersList].filter(v => v.kinds).map(categories));
    const conflict = choices.size > 1 || unavailableHashes.has(d.sha256 || '') || unavailableKeys.has(key || '')
      || peersList.some(other => other.businessKey !== key || other.input.sha256 !== d.sha256
      || fingerprint(other) !== fingerprint(q)
      || (other.invoiceId && current && String(other.invoiceId) !== current.id));
    const knownHashes = inv ? hashes(inv) : new Set<string>();
    const error = inputIssue(d);
    const archiveError = error || originalIssue(q, companies, suppliers);
    const archived = q.archivedOriginal ? q : !archiveError && !conflict ? peersList.find(p => p.archivedOriginal) : undefined;
    const canClassify = canConfirm && !!d.companyId && companies.has(d.companyId) && !!d.lines?.length
      && !q.invoiceId && !archived && !current?.maxHistory && d.issue !== 'skipped';
    const canArchiveOriginal = canClassify && !archiveError && !conflict && candidates.size === 0
      && completeKinds(q.kinds, d.lines?.length || 0) && !peersList.some(p => p.invoiceId || p.archivedOriginal);
    const blocked = error || (conflict ? 'Противоречивые реквизиты, позиции, НДС или контрольные суммы в журнале'
      : archived && candidates.size ? 'У исторического оригинала появился счёт. Требуется сверка'
      : candidates.size > 1 ? 'Несколько счетов с тем же ключом или оригиналом'
      : inv?.deletedAt ? 'Счёт в архиве. Требуется сверка'
      : current?.maxHistory && !q.invoiceId ? MAX_HISTORY_LOCK
      : !current ? archiveError || (archived ? undefined : 'Не найден рабочий счёт. Проверьте реквизиты и повторите поиск')
      : key !== invoiceKey(inv) || (knownHashes.size && !knownHashes.has(d.sha256!)) ? 'Реквизиты или контрольная сумма не совпадают'
      : undefined);
    const matching = !blocked && current ? compareImport(d, current) : undefined;
    // Только точная квитанция и непротиворечивый источник. Не создаём вторую команду
    // на строке очереди и не превращаем неподтверждённое появление в привязку.
    const receipt = current && native.get(current.id);
    // В ранних квитанциях C169 артикул поставщика хранится лишь в оригинале.
    // Для переноса без создания номенклатуры разрешаем отсутствие поля, но не
    // расхождение заполненных артикулов. Правила привязки и учёта не меняются.
    const orderMatch = receipt && current && !blocked && matching !== current.reason
      && current.lines.every(line => !line.materialId && !line.article)
      ? compareImport({ ...d, lines: d.lines?.map(line => ({ ...line, article: undefined })) }, current)
      : matching;
    if (receipt && current && !blocked && !archived && !q.kinds && orderMatch === current.reason
        && (d.source === 'MAX' || d.source === 'MAX_WEB') && d.sha256 && d.sha256 === inv.intakeSourceSha256
        && d.companyId === current.companyId && current === snapshot) {
      receipt.pendingMaxOrder = true;
      receipt.source = d.source;
      receipt.group = d.group;
    }
    const historical = matching && current ? historicalVatCheck(d, current, inv) : undefined;
    const historicalLinkable = !q.invoiceId && !current?.maxHistory && !!historical?.fits;
    const stored = !!q.invoiceId && q.historicalVat === true;
    const reason = blocked || (stored && historical?.fits ? undefined
      : [matching, historical?.conflict].filter(Boolean).join('. ') || undefined);
    const confirmed = !!q.invoiceId && !!current && String(q.invoiceId) === current.id && !reason;
    const linkable = !q.invoiceId && !!current && !current.maxHistory && !reason;
    const result = archived && !reason ? (archived.historicalReceived ? 'Исторический оригинал. Получено' : 'Исторический оригинал')
      : confirmed ? (stored ? 'Привязан оригинал. НДС только в источнике' : 'Привязка подтверждена')
      : linkable ? 'Возможный дубль' : 'На сверку';
    const origin = { source: d.source, group: d.group, fileName: d.fileName, importedAt: q.createdAt,
      ...(stored && d.vatMode && d.vatRate != null && d.vatAmount != null
        ? { originalVat: { mode: d.vatMode, rate: d.vatRate, amount: d.vatAmount } } : {}),
      periodFrom: d.periodFrom, periodTo: d.periodTo, history: q.history.map(({ date, actor, result, kinds }) => ({ date, actor, result, kinds })) };
    const version = legalHash([q._id, q.history, q.kinds, current?.version, reason, historicalLinkable,
      peersList.map(v => legalHash([v._id, categories(v), v.invoiceId, v.archivedOriginal])).sort()]);
    const item = {
      ...origin, id: String(q._id), version, reason, result, linkable, historicalLinkable, maxHistory: current?.maxHistory,
      canClassify, canArchiveOriginal, archivedOriginal: !!archived,
      ...(archived ? { archivedOriginalId: String(archived._id), historicalReceived: !!archived.historicalReceived } : {}),
      retryable: !error && !conflict && candidates.size === 0 && !q.invoiceId && !archived,
      existingInvoiceId: current?.id, existing: current, number: d.number, date: d.date,
      [supplierKey]: d.supplierId, companyId: d.companyId, companyName: companies.get(d.companyId || ''), supplierName: suppliers.get(d.supplierId || ''),
      payment: current?.payment, receipt: current?.receipt, paidAmount: current?.paidAmount, balance: current?.balance,
      receivedQty: current?.receivedQty, remainingQty: current?.remainingQty,
      amount: d.amount, currency: d.currency, vatAmount: d.vatAmount, vatMode: d.vatMode, vatRate: d.vatRate,
      lines: d.lines?.map((row, i) => ({ ...row, id: String(i + 1), kind: q.kinds?.[i] })),
    };
    // У review и duplicates общая строка с журналом. Идентификаторы добавляем только к копии.
    views.log.push(auditMax && (d.source === 'MAX' || d.source === 'MAX_WEB') ? {
      ...item,
      ...(/^[a-f0-9]{64}$/.test(d.sourceId) && { sourceId: d.sourceId }),
      ...(d.sha256 && /^[a-f0-9]{64}$/.test(d.sha256) && { sha256: d.sha256 }),
      ...(d.supplierId && /^[a-f\d]{24}$/i.test(d.supplierId) && { supplierId: d.supplierId }),
    } : item);
    if (confirmed && current && !archiveError && !stored && !current.maxHistory && d.source === 'MAX') {
      const sources = views.maxSources.get(current.id) || [];
      sources.push({ id: item.id, version });
      views.maxSources.set(current.id, sources);
    }
    if (archived && !reason) continue;
    if (confirmed && current) views.all.push({ ...current, ...origin, [supplierKey]: String(inv.supplierId), result, reason });
    else if (linkable) views.duplicates.push(item);
    else if (d.issue !== 'skipped') {
      const parent = current && receipts.get(current.id);
      if (parent && candidates.size === 1 && !conflict && !inv.deletedAt
          && (d.source === 'MAX' || d.source === 'MAX_WEB') && d.companyId && d.companyId === parent.companyId
          && d.sha256 && d.sha256 === inv.intakeSourceSha256) {
        (parent.reviewSources ??= []).push(item);
      } else views.review.push(item);
    }
  }
}

export function importPage(views: ImportViews, q: SupplyImportQueryDto) {
  if (q.from && q.to && q.from > q.to) throw new BadRequestException('Начало периода позже даты окончания');
  const supplier = supplierText(q.supplier);
  const supplierId = q.supplierId?.toLowerCase();
  const matchesSupplier = (row: Entry) =>
    (!supplierId || (row[supplierKey] || row.supplierId)?.toLowerCase() === supplierId)
    && (!supplier || supplierText(row.supplierName).includes(supplier));
  const filter = (row: Entry) => {
    const date = row.date || row.importedAt?.toISOString().slice(0, 10);
    return (!q.companyId || q.companyId === row.companyId) && (!q.source || q.source === row.source)
      && (!q.group || row.group === q.group)
      && (!q.from || (row.periodTo || date) >= q.from) && (!q.to || (row.periodFrom || date) <= q.to)
      && matchesSupplier(row)
      && (!q.number || row.number?.toLowerCase().includes(q.number.toLowerCase()))
      && (!q.payment || q.payment === row.payment) && (!q.receipt || q.receipt === row.receipt);
  };
  const recent = (a: Entry, b: Entry) =>
    (b.importedAt?.getTime() || 0) - (a.importedAt?.getTime() || 0) || a.id.localeCompare(b.id);
  const sorted = (rows: Entry[]) => rows.filter(filter).sort(recent);
  // Группа и период относятся к появлению файла. Не подмешиваем действия
  // другой группы и не меняем оригиналы для журнала и повторного чтения.
  const review = views.review.flatMap(row => {
    if (!row.reviewSources) return filter(row) ? [row] : [];
    if (!matchesSupplier(row)) return [];
    const sources = sorted(row.reviewSources);
    if (!sources.length) return filter(row) && row.source === 'C169' ? [{ ...row, reviewSources: [] }] : [];
    return [{ ...row, source: sources[0].source, group: sources[0].group, reviewSources: sources }];
  }).sort(recent);
  const unique = new Map<string, Entry>();
  for (const item of sorted(views.all)) {
    const previous = unique.get(item.id);
    if (!previous) unique.set(item.id, { ...item });
    else if (item.canConfirmHistory && !previous.canConfirmHistory) unique.set(item.id, { ...item, history: [...previous.history, ...item.history] });
    else previous.history = [...previous.history, ...item.history];
  }
  const pages = { all: [...unique.values()], review, duplicates: sorted(views.duplicates), log: sorted(views.log) };
  const selected = pages[q.view || 'all'];
  const { page, limit, skip } = parseList({ page: q.page, limit: q.limit }, { sortable: ['date'], defaultSort: '-date', maxLimit: 100 });
  const selectable = q.selection === '1' ? selected.filter(row => !row.maxHistory) : selected;
  const items: (Entry | SupplyImportItemDto)[] = q.selection === '1' ? selectable.map(({ id, version }) => ({ id, version })) : selected.slice(skip, skip + limit);
  const companies = new Map<string, string>();
  for (const row of views.log) if (row.companyId && row.companyName) companies.set(row.companyId, row.companyName);
  return {
    items, total: selectable.length, page, limit,
    counts: { all: pages.all.length, review: pages.review.length, duplicates: pages.duplicates.length, log: pages.log.length },
    companies: [...companies].map(([id, name]) => ({ id, name })),
    groups: [...new Set(views.log.flatMap(row => row.group ? [row.group] : []))].sort(),
    sources: [...new Set(views.log.map(row => row.source))].sort(),
  };
}
