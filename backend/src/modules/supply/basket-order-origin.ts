import { Types, type ClientSession, type Connection } from 'mongoose';
import type { SupplyBasket } from './supply-basket.schema';

type FactsRow = Record<string, unknown> & { _id: Types.ObjectId };

export interface BasketOrderPacket {
  operationId: string;
  requestIds: string[];
  invoiceIds: string[];
  materialIds: Types.ObjectId[];
}

export type BasketOriginSource = Pick<SupplyBasket, 'orderReceipts' | 'templateOrderReceipt' | 'returnReceipts' | 'materialIds' | 'orderDraftChanges'>
  & { _id: Types.ObjectId };

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ref = (id: unknown) => `SupplyRequest:${String(id)}`;
const isId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id);
const normalizedIds = (ids: unknown): string[] | null => Array.isArray(ids) && ids.every(isId)
  ? ids.map(id => id.toLowerCase()) : null;

export function basketOrderPackets(source: BasketOriginSource): BasketOrderPacket[] {
  type Stored = { result: Omit<BasketOrderPacket, 'materialIds'>; materialIds: Types.ObjectId[] };
  const saved: Stored[] = (Array.isArray(source.orderReceipts) ? source.orderReceipts : [])
    .map(receipt => ({ result: receipt?.result, materialIds: receipt?.materialIds }));
  if (source.templateOrderReceipt?.basketId === String(source._id)) {
    saved.push({ result: source.templateOrderReceipt, materialIds: source.materialIds });
  }
  return saved.flatMap(({ result, materialIds }) => {
    if (!result || typeof result.operationId !== 'string' || !uuid.test(result.operationId)) return [];
    const requestIds = normalizedIds(result.requestIds);
    const invoiceIds = normalizedIds(result.invoiceIds);
    const validMaterials = Array.isArray(materialIds) && materialIds.every(id => isId(String(id)));
    if (!requestIds?.length || !invoiceIds || !validMaterials || new Set(requestIds).size !== requestIds.length
      || new Set(invoiceIds).size !== invoiceIds.length) return [];
    return [{ operationId: result.operationId.toLowerCase(), requestIds, invoiceIds, materialIds: materialIds.map(id => new Types.ObjectId(String(id))) }];
  });
}

export const DRAFT_BASKET_RETURN_BLOCK = 'Состав счёта изменён в корзине — исходную операцию целиком вернуть нельзя';

export function draftOrderChange(source: BasketOriginSource, operationId: string) {
  return source.orderDraftChanges?.find(change => change.operationId === operationId);
}

/** Состав для чтения. Квитанция повтора заказа и условия её возврата остаются исходными. */
export function currentBasketOrderPackets(source: BasketOriginSource): BasketOrderPacket[] {
  return basketOrderPackets(source).map(packet => {
    const change = draftOrderChange(source, packet.operationId);
    if (!change) return packet;
    const removed = new Set(change.removedRequestIds);
    const requestIds = [...new Set([...packet.requestIds, ...change.added.map(line => line.requestId)])].filter(id => !removed.has(id));
    const materialIds = [...new Set([...packet.materialIds, ...change.added.map(line => line.materialId)].map(String))]
      .map(id => new Types.ObjectId(id));
    const invoiceIds = [...new Set([...packet.invoiceIds, ...(normalizedIds(change.adoptedInvoiceIds) ?? [])])];
    return { ...packet, requestIds, materialIds, invoiceIds };
  });
}

export function chooseOrderOrigin<T extends { packet: BasketOrderPacket }>(candidates: T[], invoiceId: unknown): T | undefined {
  if (candidates.length <= 1) return candidates[0];
  if (!invoiceId) return undefined;
  const exact = candidates.filter(({ packet }) => packet.invoiceIds.includes(String(invoiceId)));
  return exact.length === 1 ? exact[0] : undefined;
}

export interface BasketReturnFacts {
  requests: Map<string, FactsRow>;
  invoices: Map<string, FactsRow>;
  paid: Set<string>;
  received: Set<string>;
  byInvoice: Map<string, FactsRow[]>;
}

export async function readBasketReturnFacts(db: NonNullable<Connection['db']>, packets: Pick<BasketOrderPacket, 'requestIds' | 'invoiceIds'>[], session?: ClientSession): Promise<BasketReturnFacts> {
  const requests = [...new Set(packets.flatMap(packet => packet.requestIds))].map(id => new Types.ObjectId(id));
  const invoiceKeys = [...new Set(packets.flatMap(packet => packet.invoiceIds))];
  const invoices = invoiceKeys.map(id => new Types.ObjectId(id));
  const refs = requests.map(ref);
  const loadRequests = () => db.collection<FactsRow>('supplyrequests').find({
    $or: [{ _id: { $in: requests } }, { invoiceId: { $in: [...invoices, ...invoiceKeys] } }],
  }, { session, projection: { invoiceId: 1, invoiceNo: 1, invoiceDate: 1, status: 1, deletedAt: 1, paid: 1, paidAt: 1,
    receivedAt: 1, receivedQty: 1, receivedTo: 1, receiptSupplier: 1, receiptOrderedQty: 1, supplierId: 1, priceHint: 1 } }).toArray();
  const loadInvoices = () => db.collection<FactsRow>('supplyinvoices').find({ _id: { $in: invoices } }, { session }).toArray();
  const loadPayments = () => db.collection('supplyinvoicepayments').distinct('invoiceId', { invoiceId: { $in: [...invoices, ...invoiceKeys] } }, { session });
  const loadReceipts = () => db.collection('stockmovements').distinct('documentRef', { documentRef: { $in: refs }, type: 'in' }, { session });
  // Драйвер не поддерживает параллельные операции на одной транзакционной сессии.
  const [lines, headers, payments, receipts] = session
    ? [await loadRequests(), await loadInvoices(), await loadPayments(), await loadReceipts()]
    : await Promise.all([loadRequests(), loadInvoices(), loadPayments(), loadReceipts()]);
  const byInvoice = new Map<string, FactsRow[]>();
  for (const row of lines) {
    if (!row.invoiceId) continue;
    const key = String(row.invoiceId);
    if (!byInvoice.has(key)) byInvoice.set(key, []);
    byInvoice.get(key)!.push(row);
  }
  return {
    requests: new Map(lines.map(row => [String(row._id), row])),
    invoices: new Map(headers.map(row => [String(row._id), row])),
    paid: new Set<string>(payments.map(String)),
    received: new Set<string>(receipts.map(String)),
    byInvoice,
  };
}

export interface BasketDetachPreview {
  invoiceId: string;
  version: number;
  no: string;
  amount: number;
}

function requestReturnBlocker(row: FactsRow | undefined, id: string, facts: BasketReturnFacts): string | null {
  if (!row || row.deletedAt || row.status !== 'ordered') return 'Состав операции изменился — возврат невозможен';
  if (row.paid || row.paidAt || row.receivedAt || Number(row.receivedQty) > 0 || row.receivedTo || row.receiptSupplier || facts.received.has(ref(id))) {
    return 'По заявкам уже есть оплата или приёмка';
  }
  return null;
}

export function basketDetachHistoryBlocker(packet: Pick<BasketOrderPacket, 'requestIds' | 'invoiceIds'>, facts: BasketReturnFacts): string | null {
  for (const id of packet.requestIds) {
    const row = facts.requests.get(id);
    if (row?.paid || row?.paidAt) return 'По заявкам есть история оплаты';
    if (row?.receivedAt || Number(row?.receivedQty) > 0 || row?.receivedTo || row?.receiptSupplier
      || facts.received.has(ref(id))) return 'По заявкам уже началась приёмка';
  }
  for (const id of packet.invoiceIds) {
    const inv = facts.invoices.get(id);
    if (inv?.receiptBoundaryAt) return 'По счёту уже началась приёмка';
    if (facts.paid.has(id) || inv?.status === 'paid' || inv?.paidAt || Number(inv?.paidAmount) > 0
      || Number(inv?.sourcePaidAmount) > 0 || inv?.paymentSnapshot || inv?.undatedPaymentEvidence
      || (Array.isArray(inv?.paymentAdjustments) && inv.paymentAdjustments.length)
      || (Array.isArray(inv?.undatedPaymentCommands) && inv.undatedPaymentCommands.length)) {
      return 'По счёту есть история оплаты';
    }
  }
  return null;
}

/** На доске и в транзакции действуют одинаковые условия для отвязки счёта. */
export function basketDetachPreview(packet: BasketOrderPacket, facts: BasketReturnFacts): BasketDetachPreview | undefined {
  if (packet.invoiceIds.length !== 1) return undefined;
  const [invoiceId] = packet.invoiceIds;
  const inv = facts.invoices.get(invoiceId);
  if (!inv || inv.deletedAt || (inv.status !== 'draft' && inv.status !== 'issued') || typeof inv.no !== 'string' || !inv.no.trim()
    || typeof inv.version !== 'number' || !Number.isSafeInteger(inv.version) || inv.version < 1
    || typeof inv.amount !== 'number' || !Number.isFinite(inv.amount) || inv.amount < 0
    || basketDetachHistoryBlocker(packet, facts)) return undefined;

  const originals = new Set(packet.requestIds);
  const linked = facts.byInvoice.get(invoiceId) ?? [];
  if (linked.length !== originals.size || linked.some(row => {
    const id = String(row._id);
    return !originals.has(id) || requestReturnBlocker(row, id, facts)
      || String(row.supplierId ?? '').toLowerCase() !== String(inv.supplierId ?? '').toLowerCase();
  })) return undefined;
  const total = Math.round(linked.reduce((sum, row) => sum + (Number(row.priceHint) || 0), 0) * 100) / 100;
  if (inv.amount !== total) return undefined;
  return { invoiceId, version: inv.version, no: inv.no.trim(), amount: inv.amount };
}

export function basketReturnBlocker(packet: BasketOrderPacket, facts: BasketReturnFacts): string | null {
  const originals = new Set(packet.requestIds);
  const invoiceIds = new Set(packet.invoiceIds);
  for (const id of packet.requestIds) {
    const row = facts.requests.get(id);
    const blocker = requestReturnBlocker(row, id, facts);
    if (!row || blocker) return blocker;
    if (row.invoiceNo || row.invoiceDate || (row.invoiceId ? !invoiceIds.has(String(row.invoiceId)) : !!row.supplierId)) {
      return 'Связь исходных заявок со счетами изменилась';
    }
  }
  for (const id of packet.invoiceIds) {
    const inv = facts.invoices.get(id);
    if (!inv || inv.deletedAt || inv.status !== 'draft' || inv.version !== 1 || inv.no || inv.date || inv.deliveryDate
      || inv.contractId || inv.payerCompanyId || inv.note || inv.paidAt || Number(inv.paidAmount) > 0 || inv.paymentSnapshot
      || inv.paymentAccountingVersion || inv.undatedPaymentEvidence || inv.receiptBoundaryAt || facts.paid.has(id)
      || (Array.isArray(inv.fileIds) ? inv.fileIds.length : inv.fileIds != null)) {
      return 'Оформленный счёт, правки или финансовая история не позволяют вернуть корзину';
    }
    const linked = facts.byInvoice.get(id) ?? [];
    if (!linked.length || linked.some(row => !originals.has(String(row._id))
      || String(row.supplierId ?? '').toLowerCase() !== String(inv.supplierId ?? '').toLowerCase())) {
      return 'Состав счёта изменился — возврат невозможен';
    }
    const total = Math.round(linked.reduce((sum, row) => sum + (Number(row.priceHint) || 0), 0) * 100) / 100;
    if (inv.amount !== total) return 'Сумма счёта изменилась — возврат невозможен';
  }
  return null;
}
