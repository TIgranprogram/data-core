import { ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, type ClientSession, type Types } from 'mongoose';
import { oid } from '../../common/list-query';
import type { StockScope } from '../../common/stock-scope';
import { claimStockLinks } from '../../common/order-archive/write';
import type { LinkedRequest } from './supply-basket-links.service';
import { SupplyInvoiceService } from './supply-invoice.service';
import { SupplyService } from './supply.service';
import type { BasketOrderPacket } from './basket-order-origin';
import type { BasketRowDto, OrderBasketDto, ReturnBasketDetachInvoiceDto } from './dto-baskets';
import type { StoredBasketRow } from './supply-basket.schema';

export type BasketRequestPlan = Awaited<ReturnType<SupplyService['planBasketRequests']>>;
export type BasketSalesContext = { salesOrderId: Types.ObjectId; salesOrderLineId: Types.ObjectId };

@Injectable()
export class SupplyBasketOrderWriter {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly supply: SupplyService,
    private readonly invoices: SupplyInvoiceService,
  ) {}

  async plan(items: Parameters<SupplyService['planBasketRequests']>[0], rows: StoredBasketRow[],
    product: Types.ObjectId | null | undefined, scope: StockScope | null, actor: string) {
    const products = new Map<string, string | null>();
    const explicit = new Map(rows.filter(row => row.rowId).map(row => [row.materialId, row]));
    for (const row of rows) {
      const current = row.rowId ? row.purchaseProductId ?? null : product ? String(product) : null;
      if (products.has(row.materialId) && (products.get(row.materialId) !== current || explicit.has(row.materialId))) {
        throw new ConflictException('Закажите перемещённую строку этого материала отдельно, чтобы сохранить исполнение и изделие');
      }
      products.set(row.materialId, current);
    }
    const plan = await this.supply.planBasketRequests(items, scope, actor);
    return plan.map(line => {
      const key = String(line.materialId);
      const productId = products.get(key);
      const saved = explicit.get(key);
      const notes = [...new Set([line.notes, saved?.note?.trim()].filter(Boolean))].join(' · ');
      return { ...line, ...(productId ? { purchaseProductId: oid(productId, 'изделия') }
        : saved ? { purchaseProductId: null } : {}),
        ...(saved?.article ? { article: saved.article } : {}), ...(saved?.note ? { notes } : {}) };
    });
  }

  async write(plan: BasketRequestPlan, linked: LinkedRequest[], actor: string, scope: StockScope | null, session: ClientSession, salesContext?: BasketSalesContext) {
    const withSupplier = linked.filter(row => row.supplierId);
    const suppliers = [...new Set(withSupplier.map(row => String(row.supplierId).toLowerCase()))].map(id => oid(id, 'поставщика'));
    if (suppliers.length && await this.connection.db!.collection('organizations')
      .countDocuments({ _id: { $in: suppliers }, deletedAt: null }, { session }) !== suppliers.length) {
      throw new ConflictException('Поставщик изменился — обновите корзину');
    }
    if (salesContext) await claimStockLinks(this.connection.db!, session, [salesContext]);
    const requests = await this.supply.insertBasketRequests(plan, scope, session, { orderWithoutSupplier: true, salesContext });
    await this.supply.orderLinkedRequestsWithoutSupplier(linked.filter(row => !row.supplierId), session);
    const invoiceRequests = [...withSupplier, ...requests.filter(doc => doc.supplierId)].map(doc => doc._id);
    const invoiceIds = invoiceRequests.length ? await this.invoices.createDraftsInSession(invoiceRequests, actor, session) : [];
    return { requestIds: [...linked, ...requests].map(doc => String(doc._id)), invoiceIds };
  }

  async attach(plan: BasketRequestPlan, selected: BasketRowDto[], linked: LinkedRequest[], dto: OrderBasketDto, actor: string,
    scope: StockScope | null, organizationId: string | null | undefined, sourceBasketId: string, session: ClientSession) {
    const created = await this.supply.insertBasketRequests(plan, scope, session);
    const rows = new Map(selected.map(row => [row.materialId, row]));
    const articles = created.flatMap(request => {
      const article = rows.get(String(request.materialId))?.article?.trim();
      return article ? [{ updateOne: { filter: { _id: request._id }, update: { $set: { article } } } }] : [];
    });
    if (articles.length) await this.connection.db!.collection('supplyrequests').bulkWrite(articles, { session });
    const requests = [...linked, ...created].map(row => row._id);
    const invoice = await this.invoices.attachFormationRequests(dto, requests, actor, scope, organizationId, sourceBasketId, session);
    return { requestIds: requests.map(String), invoiceIds: [invoice] };
  }

  assertAttachReplay(invoiceId: string, scope: StockScope | null, session?: ClientSession) {
    return this.invoices.assertFormationReplay(invoiceId, scope, session);
  }

  returnToDraft(packet: BasketOrderPacket, requestIds: Types.ObjectId[], session: ClientSession, detachInvoice?: ReturnBasketDetachInvoiceDto) {
    return this.invoices.returnBasketDrafts(packet, requestIds, session, detachInvoice);
  }
}
