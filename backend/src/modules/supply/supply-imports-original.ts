import { legalHash } from '../../common/legal/legal-utils';
import { IMPORT_LINE_KINDS } from './dto-supply-imports';
import { INVOICE_CURRENCIES } from './invoice-financials';
import { businessKey } from './supply-imports-match';
import type { SupplyImport } from './supply-imports.schema';

const kinds: readonly string[] = IMPORT_LINE_KINDS;
const currencies: readonly string[] = INVOICE_CURRENCIES;
const digest = /^[a-f0-9]{64}$/;

export function completeKinds(values: string[] | undefined, count: number) {
  return count > 0 && values?.length === count && values.every(k => kinds.includes(k));
}

/** У архивного оригинала нет рабочего счёта для встречной сверки. Дополняет inputIssue
 * проверкой сохранённых реквизитов и сторон, не меняя расшифровку оператора. */
export function originalIssue(q: SupplyImport, companies: Map<string, string>, suppliers: Map<string, string>) {
  const d = q.input;
  if (d.kind !== 'incoming-invoice' || !digest.test(d.sourceId) || !digest.test(d.sha256 || '')
      || q.sourceKey !== legalHash([d.source, d.sourceId]) || !q.businessKey || q.businessKey !== businessKey(d)) {
    return 'Проверьте источник, контрольную сумму и ключ счёта';
  }
  if (!d.companyId || !d.supplierId || d.companyId === d.supplierId
      || !companies.get(d.companyId)?.trim() || !suppliers.get(d.supplierId)?.trim()) {
    return 'Проверьте нашу компанию и поставщика';
  }
  const day = new Date(d.date || '');
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== d.date
      || !currencies.includes(d.currency || '') || !(d.amount && d.amount > 0)
      || !['none', 'included', 'excluded'].includes(d.vatMode || '')
      || ![0, 5, 7, 10, 20, 22].includes(d.vatRate ?? 0)) {
    return 'Проверьте дату, валюту, сумму и НДС оригинала';
  }
  if (!d.lines?.length || d.lines.some(l => !l.title?.trim() || !l.unit?.trim() || !(l.quantity > 0)
      || !(l.price >= 0) || !(l.amount >= 0))) return 'Проверьте наименования, единицы, количество и цены строк';
}
