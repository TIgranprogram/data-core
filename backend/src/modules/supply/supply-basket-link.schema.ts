import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

/** Собственная связь Data Core. Исходная заявка может находиться только в одной корзине. */
@Schema({ collection: 'supplybasketlinks', versionKey: false, softDelete: false })
export class SupplyBasketLink {
  @Prop({ type: Types.ObjectId, required: true }) _id!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true, index: true }) basketId!: Types.ObjectId;
}

export const SupplyBasketLinkSchema = SchemaFactory.createForClass(SupplyBasketLink);
