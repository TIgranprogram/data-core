import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { SupplyImportRegisterDto } from './dto-supply-imports';

/** Одно появление документа у оператора. Связь со счётом хранится только здесь. */
@Schema({ softDelete: false, timestamps: true, collection: 'supplyimports', versionKey: false })
export class SupplyImport {
  _id!: Types.ObjectId;
  createdAt!: Date;
  @Prop({ type: Object, required: true }) input!: SupplyImportRegisterDto;
  @Prop({ required: true }) sourceKey!: string;
  /** Отпечаток запроса до сопоставления поставщика. Повтор не меняет уже принятое решение. */
  @Prop() registrationDigest?: string;
  @Prop() correctionDigest?: string;
  @Prop() businessKey?: string;
  @Prop({ type: Types.ObjectId, index: true }) invoiceId?: Types.ObjectId;
  /** Налоговые реквизиты остаются в неизменяемом input этого источника. */
  @Prop() historicalVat?: boolean;
  /** Классификация оператора в порядке строк input. Архивируем только одно появление. */
  @Prop({ type: [String], default: undefined }) kinds?: string[];
  @Prop() archivedOriginal?: boolean;
  @Prop() historicalReceived?: boolean;
  @Prop({ type: [Object], required: true }) history!: {
    date: Date; actor: string; result: string; digest: string;
    operation?: 'classify' | 'archive-original' | 'confirm-history'; kinds?: string[]; basis?: string;
  }[];
}
export const SupplyImportSchema = SchemaFactory.createForClass(SupplyImport);
SupplyImportSchema.index({ sourceKey: 1 }, { unique: true });
SupplyImportSchema.index({ businessKey: 1 }, { sparse: true });
SupplyImportSchema.index({ 'input.sha256': 1 }, { sparse: true });
