import { BadRequestException, ConflictException } from '@nestjs/common';
import { legalHash } from '../../common/legal/legal-utils';
import { inScope, type StockScope } from '../../common/stock-scope';
import { supplyOrderedQty } from '../../common/supply-ordered-qty';
import { IMPORT_LINE_KINDS, type SupplyImportRegisterDto } from './dto-supply-imports';
import { financials, paymentTotals, roundMoney, type FinancialRecord } from './invoice-financials';
import { AUTO_ARTICLE } from '../stock/article';
import { normInvoiceNo } from './supply-invoice-rules';

export function businessKey(d: SupplyImportRegisterDto) {
  const no = normInvoiceNo(d.number);
  return d.companyId && d.supplierId && no && d.date
    ? legalHash([d.supplierId, d.companyId, no, d.date]) : undefined;
}

export function invoiceKey(inv: FinancialRecord) {
  const no = normInvoiceNo(inv.no);
  return inv.payerCompanyId && inv.supplierId && no && inv.date instanceof Date
    ? legalHash([String(inv.supplierId), String(inv.payerCompanyId), no, inv.date.toISOString().slice(0, 10)]) : undefined;
}

export function wholeInvoice(inv: FinancialRecord, requests: FinancialRecord[], materials: Map<string, FinancialRecord>, scope: StockScope | null) {
  return requests.length > 0 && requests.every(r => {
    if (r.companyId && String(r.companyId) !== String(inv.payerCompanyId)) return false;
    if (!scope) return true;
    if (!r.materialId) return r.categoryId ? scope.categoryIds.includes(String(r.categoryId)) : scope.noCategory;
    const material = materials.get(String(r.materialId));
    return !!material && inScope(scope, material);
  });
}

// Внутренние проверки привязаны к конкретному снимку. Не передаём их через API
// и не разбираем текст ошибок, чтобы снять только проверку пустой карточки.
const checks = new WeakMap<ImportInvoice, {
  key: string; reason?: string; otherIssues: string[]; onlyMissingVat: boolean;
  mode?: string; rate?: number; declarations: Map<string, number>; internalOnly: Set<string>;
}>();

export function invoiceSnapshot(inv: FinancialRecord, requests: FinancialRecord[], materials: Map<string, FinancialRecord>,
  payments: FinancialRecord[], companyName: string, supplierName: string) {
  const issues = new Set<string>();
  const ordered = requests.map(row => ({ ...row, qty: supplyOrderedQty(row) }));
  let f: ReturnType<typeof financials> | undefined;
  try {
    f = financials(inv, ordered);
  } catch (e) {
    if (!(e instanceof BadRequestException || e instanceof ConflictException)) throw e;
    issues.add('Невозможно рассчитать суммы и НДС');
  }
  const totals = f && paymentTotals(inv, f, payments);
  if (totals?.reconciliationRequired) issues.add(totals.reconciliationReason || 'Старая оплата требует сверки');
  const rows = new Map(f?.requests.map(r => [r.id, r]));
  const missingMaterials: number[] = [];
  const internalOnly = new Set<string>();
  const lines = requests.map((r, i) => {
    const id = String(r._id);
    const financial = rows.get(id);
    const material = materials.get(String(r.materialId));
    // СКЛ — код уже привязанного товара. Для отсутствующего артикула в оригинале
    // отдельно подтверждаем карточку, не меняя строку счёта или сам каталог.
    if (material && !material.deletedAt && !r.article && !r.color && (material.colors == null || (Array.isArray(material.colors) && !material.colors.length)) &&
        typeof material.article === 'string' && typeof material.unit === 'string' && typeof r.title === 'string' && typeof r.unit === 'string' &&
        AUTO_ARTICLE.test(String(material.article || '').trim()) && clean(r.title) && clean(r.unit) &&
        clean(material.unit) === clean(r.unit) && [material.name, material.invoiceName].some(name => typeof name === 'string' && clean(name) === clean(r.title))) {
      internalOnly.add(id);
    }
    const quantity = ordered[i].qty;
    if (!material || material.deletedAt) missingMaterials.push(i + 1);
    if (!quantity || !financial || financial.sourceLineAmount == null) issues.add('Проверьте количество и сумму позиции');
    if (r.supplierId && String(r.supplierId) !== String(inv.supplierId)) issues.add('Поставщик строки отличается от счёта');
    return {
      id, title: String(r.title || ''), materialName: material?.name as string | undefined,
      kind: undefined as string | undefined, sourceLine: undefined as number | undefined,
      materialId: r.materialId ? String(r.materialId) : undefined, article: (r.article || material?.article) as string | undefined,
      color: r.color as string | undefined, unit: r.unit as string | undefined, quantity: quantity ?? 0,
      price: financial?.sourceUnitPrice, amount: financial?.sourceLineAmount, vat: financial?.sourceVatAmount,
      vatMode: financial?.vatMode, vatRate: financial?.vatRate, status: String(r.status),
      receivedQty: Number(r.receivedQty ?? (r.status === 'received' ? quantity : 0)),
      updatedAt: r.updatedAt as Date | undefined,
    };
  });
  const missingCards = missingMaterials.length
    ? 'Нет действующей номенклатуры у позиций счёта: ' + missingMaterials.join(', ') : undefined;
  const receivedQty = lines.reduce((s, l) => s + l.receivedQty, 0);
  const remainingQty = lines.reduce((s, l) => s + Math.max(0, l.quantity - l.receivedQty), 0);
  const key = invoiceKey(inv);
  if (!key || !supplierName) issues.add('Проверьте реквизиты счёта и поставщика');
  const missingVat = f?.calculatedVatAmount == null || (f.calculatedVatAmount > 0 && f.declaredVatAmount == null);
  if (f?.vatDifference) issues.add('НДС счёта расходится с расчётом');
  if (f?.sourceAmount == null || f.sourceAmount <= 0 || f.warnings.length
      || (f.currency === 'RUB' && f.sourceAmount !== inv.amount)) issues.add('Проверьте цены и итог счёта');
  const id = String(inv._id);
  const vatGap = missingVat && issues.size === 0 && !inv.intakeUid;
  const onlyMissingVat = vatGap && !missingCards;
  if (missingVat) issues.add('В счёте не указан НДС');
  const result = {
    id, invoiceId: id, invoiceVersion: Number(inv.version ?? 0), status: String(inv.status), onlyMissingVat,
    number: String(inv.no || ''), date: inv.date instanceof Date ? inv.date.toISOString().slice(0, 10) : '',
    companyName, companyId: String(inv.payerCompanyId), supplierName,
    currency: String(f?.currency || inv.currency || 'RUB'), amount: f?.sourceAmount ?? null,
    vatAmount: f?.declaredVatAmount, calculatedVatAmount: f?.calculatedVatAmount,
    maxHistory: inv.maxHistory === true,
    paidAmount: totals?.sourcePaidAmount ?? null, balance: inv.maxHistory ? 0 : totals?.sourceBalance ?? null,
    payment: inv.maxHistory ? 'historical' : totals?.paymentState,
    receipt: inv.maxHistory ? 'historical' : remainingQty <= 1e-8 ? 'received' : receivedQty > 0 ? 'partial' : 'pending',
    receivedQty: Number(receivedQty.toPrecision(15)), remainingQty: inv.maxHistory ? 0 : Number(remainingQty.toPrecision(15)), lines,
  };
  const reason = [missingCards, ...issues].filter(Boolean).join('. ') || undefined;
  const snapshot = { ...result, version: legalHash([result, inv.updatedAt, inv.supplierId, payments]), reason };
  if (inv.intakeUid && !issues.size) orderCandidates.set(snapshot, reason);
  if (key && !inv.intakeUid && !inv.deliveryAmount && !missingMaterials.some(n => lines[n - 1].materialId)) {
    const declarations = new Map<string, number>();
    for (const row of f?.requests || []) if (row.declaredVatAmount != null) declarations.set(row.id, row.declaredVatAmount);
    checks.set(snapshot, { key, reason, otherIssues: [...issues], onlyMissingVat: vatGap,
      mode: inv.vatMode, rate: inv.vatRate, declarations, internalOnly });
  }
  return snapshot;
}

export type ImportInvoice = ReturnType<typeof invoiceSnapshot>;
// Отсутствие карточки товара не препятствует закупке. Остальные причины, включая
// добавленное после расчёта расхождение квитанции, не снимаем.
const orderCandidates = new WeakMap<ImportInvoice, string | undefined>();
export function eligibleForOrder(row: ImportInvoice) {
  return orderCandidates.has(row) && orderCandidates.get(row) === row.reason;
}
const clean = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/gu, ' ');
const issueText = {
  company: 'Уточните нашу компанию', lines: 'Нужна расшифровка позиций',
  material: 'Проверьте номенклатуру', mismatch: 'Расхождение с оригиналом',
  gap: 'Пробел в истории группы', skipped: 'Пропуск в журнале импорта',
};

export function inputIssue(d: SupplyImportRegisterDto) {
  if (d.issue) return issueText[d.issue];
  if (!d.companyId) return issueText.company;
  if (!d.supplierId) return 'Проверьте ИНН и карточку поставщика. Однозначная привязка не подтверждена';
  if (!d.sha256 || !businessKey(d) || !d.currency || !d.amount) return 'Уточните оригинал, стороны, номер, дату и итог';
  if (!d.lines?.length) return issueText.lines;
  if (!d.vatMode || (d.vatMode !== 'none' && (d.vatRate == null || d.vatAmount == null))) return 'Уточните режим, ставку и сумму НДС';
  if (d.vatMode === 'none' && (d.vatRate || d.vatAmount)) return 'В счёте без НДС указана ставка или сумма налога';
  let gross = 0, vat = 0;
  for (const l of d.lines) {
    if (!l.quantity || roundMoney(l.price * l.quantity) !== l.amount) return 'Расходятся цена, количество и сумма строки';
    const rate = d.vatRate ?? 0;
    const tax = roundMoney(l.amount * rate / (d.vatMode === 'included' ? 100 + rate : 100));
    if (l.vat != null && l.vat !== tax) return 'НДС строки расходится с расчётом';
    vat += tax;
    gross += l.amount + (d.vatMode === 'excluded' ? tax : 0);
  }
  // Первичка может содержать только итоговый НДС. При этом округление по документу
  // отличается от суммы округлений по строкам. Строки источника не дополняем.
  const totalOnly = d.vatMode === 'included' && d.vatRate != null && d.lines.every(l => l.vat == null)
    && roundMoney(d.amount * d.vatRate / (100 + d.vatRate)) === d.vatAmount;
  if (roundMoney(gross) !== d.amount || (!totalOnly && roundMoney(vat) !== (d.vatAmount ?? 0))) return 'Итог или НДС расходится с суммой строк';
}

type Original = NonNullable<SupplyImportRegisterDto['lines']>[number];

/** У повторов одного файла могут отличаться группа и порядок строк, но не содержание.
 * Сортируем только отпечатки, сохраняя кратность одинаковых позиций. */
export function sourceFacts(d: SupplyImportRegisterDto, kinds?: string[]) {
  const lines = d.lines?.map((l, i) => legalHash([clean(l.title), clean(l.unit), clean(l.article),
    l.quantity, l.price, l.amount, l.vat, kinds?.[i]])).sort();
  return legalHash([d.currency, d.amount, d.vatMode, d.vatRate, d.vatAmount, lines]);
}

const sameItem = (r: ImportInvoice['lines'][number], l: Original, index: number) =>
  (r.sourceLine == null || r.sourceLine === index + 1) &&
  clean(r.title) === clean(l.title) && clean(r.unit) === clean(l.unit)
  && (!l.article || clean(r.article) === clean(l.article)) && r.quantity === l.quantity
  && r.price === l.price && r.amount === l.amount;

/** Классификация относится к строке оригинала, а порядок заявок не задан.
 * Фиксируем пару один раз, чтобы при проверке налога не подменить её похожей строкой. */
export function classifiedInvoice(d: SupplyImportRegisterDto, current: ImportInvoice, kinds?: string[]): ImportInvoice {
  if (!kinds) return current;
  const blocked = (reason: string) => ({ ...current, onlyMissingVat: false,
    reason: [current.reason, reason].filter(Boolean).join('. ') });
  const check = checks.get(current);
  if (!d.lines?.length || kinds.length !== d.lines.length || current.lines.length !== kinds.length
      || inputIssue(d) || (check && check.key !== businessKey(d))) return blocked('Проверьте реквизиты и состав оригинала');
  if (!check || check.reason !== current.reason) return kinds.some(k => k !== 'goods')
    ? blocked('Проверьте вид строки, карточки и отдельную доставку счёта') : current;
  if ((check.mode != null && check.mode !== d.vatMode) || (check.rate != null && check.rate !== (d.vatRate ?? 0))) {
    return blocked('Заполненные реквизиты НДС счёта расходятся с оригиналом');
  }
  const lines = current.lines.map(row => ({ ...row }));
  for (const [i, l] of d.lines.entries()) {
    const kind = kinds[i];
    if (!IMPORT_LINE_KINDS.some(k => k === kind)) return blocked('Не подтверждён вид строки оригинала ' + (i + 1));
    const line = lines.find(r => !r.kind && !!r.materialId === (kind === 'goods')
      && sameItem(r, l, i) && (clean(r.article) === clean(l.article)
        || (kind === 'goods' && !l.article && check.internalOnly.has(r.id)))
      && (!check.declarations.has(r.id) || check.declarations.get(r.id) === l.vat));
    if (!line) return { ...current, onlyMissingVat: false,
      reason: [...check.otherIssues, 'Проверьте вид, привязку номенклатуры и реквизиты строки оригинала ' + (i + 1)].join('. ') };
    line.kind = kind;
    line.sourceLine = i + 1;
  }
  return { ...current, lines, reason: check.otherIssues.join('. ') || undefined, onlyMissingVat: check.onlyMissingVat };
}

/** После полной проверки источника и бизнес-ключа допускаются только пропуски.
 * Даже ноль и явно заданное «без НДС» считаются заполненными значениями. */
export function historicalVatCheck(d: SupplyImportRegisterDto, current: ImportInvoice, inv: FinancialRecord) {
  // Без НДС — явный режим оригинала. Пустая ставка или ставка 0 сами по себе его не подтверждают.
  const none = d.vatMode === 'none';
  if (none && (current.status !== 'paid' || current.payment !== 'paid' || current.balance !== 0 ||
      current.paidAmount !== current.amount || inv.vatMode != null || inv.vatRate != null ||
      inv.declaredVatAmount != null || current.calculatedVatAmount != null)) return;
  if (!current.onlyMissingVat || !['draft', 'issued', 'paid'].includes(current.status) || current.receipt !== 'received'
      || !normInvoiceNo(current.number) || inv.intakeUid || inputIssue(d) || invoiceKey(inv) !== businessKey(d)
      || current.currency !== d.currency || current.amount !== d.amount || !d.lines?.length
      || d.lines.length !== current.lines.length || !['included', 'excluded', 'none'].includes(d.vatMode || '')
      || d.vatRate == null || d.vatAmount == null || inv.deliveryAmount) return;
  if ((inv.vatMode != null && inv.vatMode !== d.vatMode) || (inv.vatRate != null && inv.vatRate !== d.vatRate)
      || (current.vatAmount != null && current.vatAmount !== d.vatAmount)
      || (current.calculatedVatAmount != null && current.calculatedVatAmount !== d.vatAmount)) {
    return { conflict: 'Заполненные реквизиты НДС счёта расходятся с оригиналом' };
  }
  const left = [...current.lines];
  // Строки с артикулом сопоставляем первыми. Исходный порядок документа не меняем.
  for (const [i, l] of [...d.lines.entries()].sort((a, b) => Number(!!b[1].article) - Number(!!a[1].article))) {
    const index = left.findIndex(r => sameItem(r, l, i));
    if (index < 0) return;
    const [row] = left.splice(index, 1);
    const declared = inv.financialLines?.[row.id]?.declaredVatAmount;
    if (none && (row.vatMode != null || row.vatRate != null || row.vat != null || declared != null ||
        // В классифицированной строке код уже проверен вместе с номером строки оригинала.
        (!row.kind && clean(row.article) !== clean(l.article)))) return;
    if (row.status !== 'received' || row.receivedQty !== row.quantity
        || (!row.materialId && (!row.kind || row.kind === 'goods' || row.sourceLine !== i + 1))) return;
    if ((row.vatMode != null && row.vatMode !== d.vatMode)
        || (row.vatRate != null && row.vatRate !== d.vatRate)
        || (declared != null && declared !== l.vat)
        || (l.vat != null && row.vat != null && l.vat !== row.vat)) {
      return { conflict: 'Сверьте заполненный НДС строки счёта ' + (current.lines.indexOf(row) + 1) };
    }
  }
  return { fits: true };
}

/** Вхождения одинаковых строк считаются отдельно. Порядок заявок в Mongo не доказывает порядок оригинала. */
export function compareImport(d: SupplyImportRegisterDto, current: ImportInvoice) {
  const problems = new Set([inputIssue(d), current.reason]);
  if (current.status === 'cancelled') problems.add('Счёт отменён');
  if (current.currency !== d.currency || current.amount !== d.amount) problems.add('Расходится итог или валюта');
  if (current.calculatedVatAmount == null) {
    if (!current.reason?.includes('В счёте не указан НДС')) problems.add('В счёте не указан НДС');
  } else if (current.calculatedVatAmount !== (d.vatAmount ?? 0)) problems.add('Расходится итоговый НДС');
  const left = [...current.lines];
  const unmatched: number[] = [];
  const original = d.lines || [];
  // Сначала исключаем полные совпадения. Одинаковые товары могут иметь разные данные НДС.
  original.forEach((l, i) => {
    const index = left.findIndex(r => sameItem(r, l, i) && r.vatMode === d.vatMode
      && (r.vatRate ?? 0) === (d.vatRate ?? 0) && (l.vat == null || l.vat === r.vat));
    if (index < 0) unmatched.push(i);
    else left.splice(index, 1);
  });
  const missing: number[] = [], different: number[] = [];
  for (const i of unmatched) {
    const index = left.findIndex(r => sameItem(r, original[i], i));
    if (index < 0) {
      problems.add('Позиции не совпадают с оригиналом');
      continue;
    }
    const [row] = left.splice(index, 1);
    const absent = !row.vatMode || (row.vatMode !== 'none' && row.vatRate == null)
      || (original[i].vat != null && row.vat == null);
    (absent ? missing : different).push(i + 1);
  }
  if (missing.length) problems.add('Не заполнен НДС по строкам оригинала: ' + missing.join(', '));
  if (different.length) problems.add('Расходится НДС по строкам оригинала: ' + different.join(', '));
  if (left.length) problems.add('Позиции не совпадают с оригиналом');
  return [...problems].filter(Boolean).join('. ') || undefined;
}
