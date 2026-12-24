import { ConflictException } from '@nestjs/common';
import type { ClientSession, Model } from 'mongoose';
import type { StockBatchDto } from './dto';
import type { ReservationDocument } from './schemas/reservation.schema';
import type { StockMovementDocument } from './schemas/stock-movement.schema';

const id = (value: unknown) => String(value ?? '').toLowerCase();

/** В пакете ключ есть только у первой строки. До возврата остатков сверяем весь состав.
 * Удалённые записи учитываем только для отказа, их содержимое клиенту не передаём. */
export async function previousIncomingBatch(
  movements: Model<StockMovementDocument>, reservations: Model<ReservationDocument>,
  dto: StockBatchDto, quantities: ReadonlyMap<string, number>, lineNotes: ReadonlyMap<string, string>,
  userId?: string, session?: ClientSession,
): Promise<string | undefined> {
  const filter = { clientUid: dto.clientUid };
  const conflict = new ConflictException('Ключ уже использован для другой складской операции');
  const options = { includeSoftDeleted: true, limit: 2 };
  const heads = await movements.find(filter, null, options).session(session ?? null).lean().exec();
  if (heads.length > 1 || await reservations.findOne(filter, { _id: 1 }, { includeSoftDeleted: true })
    .session(session ?? null).lean().exec()) throw conflict;
  const head = heads[0];
  if (!head) return;
  if (!head.batchId || head.type !== 'in' || head.deletedAt || head.cancelledAt || id(head.createdBy) !== id(userId)) throw conflict;
  const rows = await movements.find({ batchId: head.batchId }, null, { includeSoftDeleted: true, limit: quantities.size + 1 })
    .session(session ?? null).lean().exec();
  // prepareTarget сохраняет назначение прихода только при возврате.
  const target = dto.isReturn ? dto : undefined;
  const remaining = new Map(quantities);
  if (rows.length !== remaining.size || rows.filter(row => row.clientUid === dto.clientUid).length !== 1) throw conflict;
  for (const row of rows) {
    const key = id(row.materialId);
    const notes = [dto.note?.trim(), lineNotes.get(key)].filter(Boolean).join('; ');
    if (row.type !== 'in' || row.deletedAt || row.cancelledAt || row.cancelOf || row.reservationId ||
        (row.clientUid && row.clientUid !== dto.clientUid) || id(row.createdBy) !== id(userId) ||
        !remaining.has(key) || remaining.get(key) !== row.qty || (row.notes ?? '') !== notes ||
        (row.documentRef ?? '') !== (dto.documentRef ?? '') || !!row.isReturn !== !!dto.isReturn ||
        id(row.salesOrderLineId) !== id(target?.salesOrderLineId) ||
        ((!target?.salesOrderLineId || target?.salesOrderId) && id(row.salesOrderId) !== id(target?.salesOrderId)) ||
        id(row.issuedToPersonId) !== id(target?.personId) || (row.issuedTo ?? '') !== (target?.issuedTo?.trim().slice(0, 200) ?? '') ||
        dto.reason?.trim() || dto.writeOff) throw conflict;
    remaining.delete(key);
  }
  return String(head.batchId);
}
