import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Types, type Connection, type Model } from 'mongoose';
import { claimStockLinks } from '../../common/order-archive/write';
import type { CreateSupplyRequestDto } from './dto';
import type { SupplyRequestDocument } from './supply-request.schema';

const fields = ['title', 'unit', 'qty', 'priceHint', 'supplierId', 'payerCompanyId', 'invoiceNo', 'invoiceDate', 'salesOrderId'] as const;

export function prepareDocumentLine(dto: CreateSupplyRequestDto) {
  const allowed = new Set<string>([...fields, 'documentLine', 'clientUid']);
  for (const [key, value] of Object.entries(dto)) {
    if (value !== undefined && !allowed.has(key)) throw new BadRequestException(`Лишнее поле строки документа: ${key}`);
  }
  if (!dto.clientUid?.trim() || !dto.title?.trim() || !dto.unit?.trim() || !dto.invoiceNo?.trim()) {
    throw new BadRequestException('Укажите ключ повтора, наименование, единицу и номер счёта');
  }
  if (!(typeof dto.qty === 'number' && dto.qty > 0 && Number.isFinite(dto.qty)
    && typeof dto.priceHint === 'number' && dto.priceHint >= 0 && Number.isFinite(dto.priceHint))) {
    throw new BadRequestException('Укажите количество и сумму строки документа');
  }
  const date = dto.invoiceDate || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toJSON()?.slice(0, 10) !== date) {
    throw new BadRequestException('Укажите календарную дату счёта ГГГГ-ММ-ДД');
  }
  if (!dto.supplierId || !dto.payerCompanyId || (dto.salesOrderId !== undefined && !/^[\da-f]{24}$/i.test(dto.salesOrderId))) {
    throw new BadRequestException('Проверьте поставщика, нашу компанию и выбранный заказ');
  }
  return {
    clientUid: dto.clientUid.trim(), title: dto.title.trim(), unit: dto.unit.trim(), qty: dto.qty,
    priceHint: dto.priceHint, supplierId: new Types.ObjectId(dto.supplierId), companyId: new Types.ObjectId(dto.payerCompanyId),
    invoiceNo: dto.invoiceNo.trim(), invoiceDate: new Date(date),
    salesOrderId: dto.salesOrderId ? new Types.ObjectId(dto.salesOrderId) : undefined,
  };
}

type Line = ReturnType<typeof prepareDocumentLine>;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export async function storeDocumentLine(connection: Connection, model: Model<SupplyRequestDocument>, line: Line,
  actorId: string | undefined, nextNumber: () => Promise<number>) {
  // Уникальный первичный ключ защищает даже одновременные отправки до появления строки в выдаче.
  const _id = new Types.ObjectId(sha('document-line:' + line.clientUid).slice(0, 24));
  const fingerprint = 'document-line:' + sha(JSON.stringify(line));
  const previous = () => model.findOne({ _id })
    .setOptions({ includeSoftDeleted: true }).lean().exec();
  const replay = (row: NonNullable<Awaited<ReturnType<typeof previous>>>) => {
    const matches = row.title === line.title && row.qty === line.qty && row.unit === line.unit
      && row.priceHint === line.priceHint && row.invoiceNo === line.invoiceNo
      && row.invoiceDate?.getTime() === line.invoiceDate.getTime()
      && String(row.supplierId) === String(line.supplierId) && String(row.companyId) === String(line.companyId)
      && String(row.salesOrderId ?? '') === String(line.salesOrderId ?? '') && !row.materialId && !row.categoryId;
    if (!matches || row.clientUid !== fingerprint || row.deletedAt) throw new ConflictException('Строка с таким ключом изменена или удалена');
    return _id;
  };
  const existing = await previous();
  if (existing) return replay(existing);
  const db = connection.db!;
  const session = await connection.startSession();
  try {
    await session.withTransaction(async () => {
      const orgs = db.collection('organizations');
      const options = { session, projection: { _id: 1 } };
      if (!await orgs.findOne({ _id: line.companyId, deletedAt: null, isOurCompany: true }, options))
        throw new BadRequestException('Выберите действующую нашу компанию');
      if (!await orgs.findOne({ _id: line.supplierId, deletedAt: null, isOurCompany: { $ne: true }, type: 'supplier' }, options))
        throw new BadRequestException('Выберите действующего внешнего поставщика');
      let orderLabel: string | undefined;
      if (line.salesOrderId) {
        const order = await db.collection('salesorders').findOne({ _id: line.salesOrderId, deletedAt: null }, { session, projection: { orderNo: 1, customer: 1 } });
        if (!order) throw new BadRequestException('Заказ не найден');
        orderLabel = `Заказ № ${order.orderNo}${order.customer ? ' · ' + order.customer : ''}`;
      }
      await claimStockLinks(db, session, [line]);
      await model.create([{
        ...line, _id, clientUid: fingerprint, num: await nextNumber(), requestDate: line.invoiceDate,
        createdBy: actorId, orderLabel, status: 'requested', paid: false,
      }], { session });
    });
    return _id;
  } catch (error) {
    if ((error as {code?: number}).code !== 11000) throw error;
    const winner = await previous();
    if (!winner) throw error;
    return replay(winner);
  } finally {
    await session.endSession();
  }
}
