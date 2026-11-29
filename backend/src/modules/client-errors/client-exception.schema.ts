import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';
import type { ExceptionContextDto, ResolveExceptionDto } from './dto/exception.dto';

@Schema({ collection: 'clientexceptions', versionKey: false, softDelete: false })
export class ClientException {
  @Prop({ type: String }) _id!: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true }) owner!: Types.ObjectId;
  @Prop({ required: true }) eventId!: string;
  @Prop({ type: Object, required: true }) context!: ExceptionContextDto;
  @Prop({ required: true }) fingerprint!: string;
  @Prop() contour?: string;
  @Prop({ required: true }) createdAt!: Date;
  @Prop({ type: String, required: true }) status!: 'open' | 'resolved';
  @Prop({ required: true }) revision!: number;
  @Prop({ type: Object }) decision?: ResolveExceptionDto & { actor: string; at: Date };
  @Prop() expiresAt?: Date;
}
export const ClientExceptionSchema = SchemaFactory.createForClass(ClientException);
ClientExceptionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
ClientExceptionSchema.index({ createdAt: -1, _id: -1 });
ClientExceptionSchema.index({ owner: 1, createdAt: -1, _id: -1 });
