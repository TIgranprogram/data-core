import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AttachFreeInvoiceDraftDto } from './dto-invoice';

type Row = Record<string, unknown>;

/** У старой команды без исходной операции должен остаться тот же отпечаток. */
export function attachDraftCommand(invoiceId: string, dto: AttachFreeInvoiceDraftDto, actor: string) {
  const operationId = dto.operationId.toLowerCase();
  const requestIds = dto.requestIds.map(value => value.toLowerCase()).sort();
  const targetIds = dto.targetRequestIds.map(value => value.toLowerCase()).sort();
  if (new Set(requestIds).size !== requestIds.length || !Number.isSafeInteger(dto.version)) {
    throw new BadRequestException('Укажите уникальные позиции и текущую версию черновика');
  }
  if ((dto.sourceBasketId !== undefined || dto.sourceOperationId !== undefined) && (!dto.sourceBasketId || !dto.sourceOperationId)) {
    throw new BadRequestException('Укажите исходную корзину вместе с её операцией');
  }
  const source = dto.sourceBasketId && dto.sourceOperationId
    ? { basketId: dto.sourceBasketId.toLowerCase(), operationId: dto.sourceOperationId.toLowerCase() } : undefined;
  const hash = createHash('sha256').update(JSON.stringify(['freeDraft', actor, invoiceId, operationId,
    dto.version, requestIds, targetIds, ...(source ? [source.basketId, source.operationId] : [])])).digest('hex');
  return { operationId, requestIds, targetIds, source, hash };
}

export function assertOrderedTransfer(invoice: Row, rows: Row[], organizationId?: string | null) {
  if (invoice.orderInWork || invoice.maxHistory || invoice.deliveryAmount || invoice.deliveryDate
      || rows.some(row => row.orderInWork || row.maxHistory || row.paid || row.paidAt || row.receivedAt || row.receivedTo
        || row.receivedQty || row.receiptOrderedQty || row.receiptSupplier || row.receiveUid || row.privateReceiveReplay)) {
    throw new ConflictException('Проверьте этап, историю оплаты и приёмки всех позиций');
  }
  const payers = new Set([invoice.payerCompanyId, ...rows.map(row => row.companyId)].filter(Boolean).map(String));
  if (payers.size > 1) throw new ConflictException('В выбранных позициях разные плательщики');
  if (organizationId && ([...payers].some(id => id !== organizationId)
      || rows.some(row => row.organizationId && String(row.organizationId) !== organizationId))) {
    throw new ForbiddenException('Часть позиций относится к другой организации');
  }
}
