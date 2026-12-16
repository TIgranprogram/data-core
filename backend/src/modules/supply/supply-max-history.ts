import { ConflictException } from '@nestjs/common';
import type { ClientSession, Connection } from 'mongoose';
import { legalHash } from '../../common/legal/legal-utils';
import type { FinancialRecord } from './invoice-financials';
import type { ImportViews } from './supply-imports-views';

export const MAX_HISTORY_LOCK = 'По оригиналу MAX подтверждено, что счёт уже оплачен и принят ранее. Повторные операции и изменения запрещены';

export function assertOperational(row: unknown) {
  if ((row as { maxHistory?: boolean } | null)?.maxHistory === true) throw new ConflictException(MAX_HISTORY_LOCK);
}

/** Нужен чистый документ без проведённых, отменённых или недатированных операций. */
export function historyAllowed(inv: FinancialRecord, lines: FinancialRecord[], payments: FinancialRecord[]) {
  return !inv.maxHistory && !inv.orderInWork && !!String(inv.no || '').trim() && inv.date instanceof Date
    && Number.isFinite(inv.date.getTime()) && ['draft', 'issued'].includes(inv.status)
    && !inv.paidAt && !inv.paidAmount && !inv.sourcePaidAmount && !inv.paymentSnapshot && !inv.paymentAdjustments?.length
    && !inv.receiptBoundaryAt && !inv.undatedPaymentEvidence && !inv.undatedPaymentCommands?.length
    && !payments.length && lines.length > 0 && lines.every(row =>
      !row.maxHistory && !row.orderInWork && row.status === 'ordered' && !row.paid && !row.paidAt
      && !row.receivedQty && !row.receivedAt && !row.receiptOrderedQty && !row.receivedTo && !row.receiveUid
      && (!row.invoiceNo || String(row.invoiceNo).trim() === String(inv.no).trim())
      && (!row.invoiceDate || (row.invoiceDate instanceof Date && Number.isFinite(row.invoiceDate.getTime())
        && row.invoiceDate.toISOString().slice(0, 10) === inv.date.toISOString().slice(0, 10))));
}

/** Проверка движений одним запросом по уже сверенным MAX. Повторяется внутри транзакции. */
export async function prepareMaxHistory(db: Connection, views: ImportViews, eligible: Set<string>, session?: ClientSession) {
  // Версия документа зависит от подтверждённых источников и одинакова для всех читателей.
  // Доступ к команде определяет только проверенный сервером список eligible.
  for (const sources of views.maxSources.values()) sources.sort((a, b) => a.id.localeCompare(b.id));
  for (const row of views.all) {
    const sources = views.maxSources.get(row.id);
    if (sources?.length) row.version = legalHash([row.version, sources]);
  }
  if (!eligible.size) return;
  const blocked = new Set(views.review.map(row => row.existingInvoiceId));
  const candidates = views.all.filter(row => eligible.has(row.id) && !blocked.has(row.id) && views.maxSources.has(row.id)
    && row.payment === 'unpaid' && row.receipt === 'pending' && !row.onlyMissingVat && !row.reason);
  if (!candidates.length) return;
  const references = new Map(candidates.flatMap(row => row.lines.map(line => ['supplyrequest:' + line.id.toLowerCase(), row.id] as const)));
  const moves = await db.db!.collection('stockmovements').find(
    { type: 'in', documentRef: { $in: [...references.keys()] } },
    { projection: { documentRef: 1 }, collation: { locale: 'en', strength: 2 }, session },
  ).toArray();
  for (const move of moves) blocked.add(references.get(String(move.documentRef).toLowerCase()));
  for (const row of candidates) {
    if (blocked.has(row.id)) continue;
    row.canConfirmHistory = row.source === 'MAX';
  }
}
