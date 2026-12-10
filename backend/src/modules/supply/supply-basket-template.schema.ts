import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import type { BasketRowDto } from './dto-baskets';

export type BasketTemplateRow = Pick<BasketRowDto, 'materialId' | 'qty' | 'name' | 'article' | 'supplierId' | 'supplierName' | 'orderLengthM' | 'pipe' | 'note'>
  & { unit: string; cuttingNeedsReview?: boolean };

@Schema({ collection: 'supplybaskettemplates', timestamps: { createdAt: true, updatedAt: false }, versionKey: false, softDelete: false })
export class SupplyBasketTemplate {
  @Prop({ type: Types.ObjectId, required: true }) _id!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) productId!: Types.ObjectId;
  @Prop({ type: Types.ObjectId }) organizationId?: Types.ObjectId;
  @Prop({ required: true }) name!: string;
  @Prop({ required: true }) revision!: number;
  @Prop({ required: true }) baseQty!: number;
  @Prop({ type: [MongoSchema.Types.Mixed], required: true }) rows!: BasketTemplateRow[];
  @Prop({ type: Types.ObjectId, required: true }) createdBy!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) sourceBasketId!: Types.ObjectId;
  @Prop({ required: true }) sourceRevision!: number;
  createdAt!: Date;
}

export const SupplyBasketTemplateSchema = SchemaFactory.createForClass(SupplyBasketTemplate);
SupplyBasketTemplateSchema.index({ productId: 1, createdAt: -1, _id: -1 });
