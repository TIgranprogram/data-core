import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import type { BasketRowDto } from './dto-baskets';

export interface BasketReceiptLine {
  id: string;
  num: number;
  materialId: string;
  qty: number;
  unit?: string;
  status: 'requested';
  supplierId?: string;
}

/** Корзины Data Core: подтверждения храним отдельно от редактируемого содержимого. */
@Schema({ collection: 'supplybaskets', timestamps: true, versionKey: false, softDelete: false })
export class SupplyBasket {
  @Prop({ required: true }) revision!: number;
  @Prop({ required: true, enum: ['draft', 'submitted', 'removed'] }) state!: 'draft' | 'submitted' | 'removed';
  @Prop({ type: [MongoSchema.Types.Mixed], default: [] }) rows!: BasketRowDto[];
  @Prop({ type: [Types.ObjectId], default: [] }) materialIds!: Types.ObjectId[];
  @Prop({ type: Types.ObjectId, required: true }) createdBy!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) updatedBy!: Types.ObjectId;
  @Prop() createHash?: string;
  @Prop() submitHash?: string;
  @Prop({ type: [MongoSchema.Types.Mixed], default: undefined }) receipt?: BasketReceiptLine[];
  createdAt!: Date;
  updatedAt!: Date;
}

export const SupplyBasketSchema = SchemaFactory.createForClass(SupplyBasket);
SupplyBasketSchema.index({ state: 1, updatedAt: -1, _id: -1 });
