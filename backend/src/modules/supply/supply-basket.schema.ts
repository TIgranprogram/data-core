import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import type { BasketRowDto, OrderBasketResultDto } from './dto-baskets';

export type StoredBasketRow = BasketRowDto & { purchaseProductId?: string | null };

export interface BasketReceiptLine {
  id: string;
  num: number;
  materialId: string;
  qty: number;
  unit?: string;
  status: 'requested';
  supplierId?: string;
}

export interface BasketOrderReceipt {
  hash: string;
  materialIds: Types.ObjectId[];
  linkedRequestIds?: Types.ObjectId[];
  result: OrderBasketResultDto;
}

export interface BasketOrderDraftChange {
  operationId: string;
  added: Array<{ requestId: string; materialId: Types.ObjectId }>;
  removedRequestIds: string[];
  adoptedInvoiceIds?: string[];
}

export interface BasketReturnReceipt {
  operationId: string;
  requestIds: string[];
  returnedAt: Date;
  returnedBy: Types.ObjectId;
  detachHash?: string;
  destinationId?: string;
}

/** Корзины Data Core: подтверждения храним отдельно от редактируемого содержимого. */
@Schema({ collection: 'supplybaskets', timestamps: true, versionKey: false, softDelete: false })
export class SupplyBasket {
  @Prop({ required: true }) revision!: number;
  @Prop({ required: true, enum: ['draft', 'submitted', 'removed'] }) state!: 'draft' | 'submitted' | 'removed';
  @Prop({ type: [MongoSchema.Types.Mixed], default: [] }) rows!: StoredBasketRow[];
  @Prop({ type: [Types.ObjectId], default: [] }) materialIds!: Types.ObjectId[];
  @Prop({ type: Types.ObjectId, required: true }) createdBy!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) updatedBy!: Types.ObjectId;
  @Prop({ type: String }) name?: string | null;
  @Prop({ type: Types.ObjectId }) productId?: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId }) organizationId?: Types.ObjectId;
  @Prop({ type: Types.ObjectId }) templateId?: Types.ObjectId;
  @Prop() templateRevision?: number;
  @Prop() templateQty?: number;
  @Prop() templateScale?: number;
  @Prop({ type: Types.ObjectId }) salesOrderLineId?: Types.ObjectId;
  @Prop() templateOrderHash?: string;
  @Prop({ type: Types.ObjectId }) templateOrderOrgId?: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.Mixed }) templateOrderReceipt?: { operationId: string; basketId: string; requestIds: string[]; invoiceIds: string[] };
  @Prop() createHash?: string;
  @Prop() moveHash?: string;
  @Prop({ type: [String], default: undefined }) moveHashes?: string[];
  @Prop() submitHash?: string;
  @Prop({ type: [MongoSchema.Types.Mixed], default: undefined }) receipt?: BasketReceiptLine[];
  @Prop({ type: [MongoSchema.Types.Mixed], default: undefined }) orderReceipts?: BasketOrderReceipt[];
  @Prop({ type: [MongoSchema.Types.Mixed], default: undefined }) orderDraftChanges?: BasketOrderDraftChange[];
  @Prop({ type: [MongoSchema.Types.Mixed], default: undefined }) returnReceipts?: BasketReturnReceipt[];
  createdAt!: Date;
  updatedAt!: Date;
}

export const SupplyBasketSchema = SchemaFactory.createForClass(SupplyBasket);
SupplyBasketSchema.index({ state: 1, updatedAt: -1, _id: -1 });
SupplyBasketSchema.index({ 'orderReceipts.result.requestIds': 1 }, { sparse: true });
SupplyBasketSchema.index({ 'templateOrderReceipt.requestIds': 1 }, { sparse: true });
SupplyBasketSchema.index({ 'orderDraftChanges.added.requestId': 1 }, { sparse: true });
