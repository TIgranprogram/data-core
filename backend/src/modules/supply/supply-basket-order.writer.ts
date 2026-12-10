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
import type { ReturnBasketDetachInvoiceDto } from './dto-baskets';

export type BasketRequestPlan = Awaited<ReturnType<SupplyService['planBasketRequests']>>;
export type BasketSalesContext = { salesOrderId: Types.ObjectId; salesOrderLineId: Types.ObjectId };

@Injectable()
export class SupplyBasketOrderWriter {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly supply: SupplyService,
    private readonly invoices: SupplyInvoiceService,
  ) {}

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

  returnToDraft(packet: BasketOrderPacket, requestIds: Types.ObjectId[], session: ClientSession, detachInvoice?: ReturnBasketDetachInvoiceDto) {
    return this.invoices.returnBasketDrafts(packet, requestIds, session, detachInvoice);
  }
}
