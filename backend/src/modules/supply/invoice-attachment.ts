import { BadRequestException, ConflictException } from '@nestjs/common';
import { undatedHash } from './undated-payment';
import type { InvoiceAttachmentDto, PatchInvoiceDto } from './dto-invoice';
import type { FinancialRecord } from './invoice-financials';
import { hasStoredCutting } from './template-cutting';

type Row = Record<string, unknown>;

/** В хеш входят реквизиты, состав операции и исполнитель; порядок ключей JSON роли не играет. */
export function attachmentReceipt(dto: PatchInvoiceDto, actorId?: string) {
  const attachment = dto.attachment!;
  const lines = attachment.lines.map(line => [line.id.toLowerCase(), line.amount ?? null, ...(line.qty === undefined ? [] : [line.qty])])
    .sort(([a], [b]) => String(a).localeCompare(String(b)));
  const hash = undatedHash({ ...dto, attachment: { ...attachment, clientUid: undefined, lines }, actorId: actorId ?? null });
  return { uid: attachment.clientUid, hash };
}

export function checkAttachment(invoice: Row, dto: InvoiceAttachmentDto, receipt: { uid: string; hash: string }) {
  const saved = invoice.attachmentReceipt as typeof receipt | undefined;
  if (saved?.uid === receipt.uid) {
    if (saved.hash !== receipt.hash) throw new ConflictException('С этим ключом уже был привязан другой документ');
    return true;
  }
  if (invoice.status !== 'draft' || Number(invoice.version ?? 0) !== dto.version) {
    throw new ConflictException('Черновик изменился — откройте счёт заново');
  }
  return false;
}

export function attachmentQuantities(invoice: Row, dto: InvoiceAttachmentDto, lines: Row[]) {
  const requested = new Map(dto.lines.filter(line => line.qty !== undefined).map(line => [line.id.toLowerCase(), line.qty!]));
  const changed = new Map<string, number>();
  for (const line of lines) {
    const id = String(line._id);
    const qty = requested.get(id);
    if (qty === undefined || qty === line.qty) continue;
    if (String(invoice.no ?? '').trim() || line.status !== 'ordered' || hasStoredCutting(line.notes as string | undefined)) {
      throw new ConflictException('Количество этой позиции нельзя изменить при привязке счёта');
    }
    changed.set(id, qty);
  }
  return changed;
}

/** Сохраняет налоговые признаки строки и исходные значения, которые оператор не менял. */
export function attachmentFinancialLines(dto: InvoiceAttachmentDto, invoice: FinancialRecord, lines: Row[]) {
  const incoming = new Map(dto.lines.map(line => [line.id.toLowerCase(), line]));
  if (incoming.size !== dto.lines.length || incoming.size !== lines.length || lines.some(line => !incoming.has(String(line._id)))) {
    throw new ConflictException('Состав счёта изменился — откройте счёт заново');
  }
  const stored = { ...(invoice.financialLines || {}) };
  for (const line of lines) {
    const id = String(line._id);
    const amount = incoming.get(id)!.amount;
    if (amount !== undefined) {
      stored[id] = { ...stored[id], sourceLineAmount: amount };
      // Прежняя цена за единицу относилась к прежней сумме.
      if (stored[id].sourceUnitPrice !== undefined && amount !== stored[id].sourceUnitPrice * Number(line.qty)) delete stored[id].sourceUnitPrice;
    } else if (stored[id]?.sourceLineAmount == null && stored[id]?.sourceUnitPrice == null
      && ((invoice.currency || 'RUB') !== 'RUB' || line.priceHint == null)) {
      throw new BadRequestException('Укажите сумму каждой позиции. Для бесплатной позиции введите 0');
    }
  }
  return stored;
}
