import type { OfferLayoutDto } from './dto';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { LegalBundleSchema, SourceLineSchema, LegalReceiptSchema, LegalHistorySchema } from '../../common/legal/legal.schema';

export type OfferDocument = HydratedDocument<CommercialOffer>;
export type OfferBackgroundDocument = HydratedDocument<OfferBackground>;

export const OFFER_STATUSES = ['draft', 'sent', 'accepted', 'paid', 'rejected', 'cancelled'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

/** Строка КП: изделие каталога необязательно (бывает свободный текст). */
@Schema({ _id: false })
export class OfferItem {
  @Prop({ type: String, enum: ['product', 'delivery'] }) lineKind?: string;
  @Prop({ type: Boolean }) pageBreakBefore?: boolean;
  @Prop({ type: Number, min: 8, max: 42 }) photoMm?: number;
  @Prop({ type: Number, min: 7, max: 65 }) rowMm?: number;
  @Prop({ type: String, maxlength: 100 }) sourceRowKey?: string;
  @Prop({ type: SourceLineSchema }) sourceLine?: Record<string, unknown>;
  @Prop({ type: String, enum: ['included', 'excluded'] }) scopeState?: 'included' | 'excluded';
  @Prop({ type: String, maxlength: 1000 }) exclusionReason?: string;
  @Prop({ type: Date }) exclusionConfirmedAt?: Date;
  @Prop({ type: Date }) exclusionEventDate?: Date | null;
  @Prop({ type: String, enum: ['unmatched', 'confirmed', 'none'] }) matchStatus?: string;

  @Prop({ type: Types.ObjectId }) productId?: Types.ObjectId;
  @Prop({ type: String, required: true, trim: true, maxlength: 300 }) productName!: string;
  @Prop({ type: String, trim: true, maxlength: 100 }) productSku?: string;
  @Prop({ type: String, trim: true, maxlength: 1000 }) description?: string;
  @Prop({ type: String, trim: true, maxlength: 100 }) color?: string;
  @Prop({ type: String, trim: true, maxlength: 100 }) size?: string;
  /** Закрытый снимок проекта КП. Ссылку назначает только сервер. */
  @Prop({ type: Object }) projectPhoto?: import('./project-files').ProjectFile;
  @Prop({ type: String, trim: true, maxlength: 500 }) photoUrl?: string;
  @Prop({ type: Number, required: true, min: 0 }) quantity!: number;
  @Prop({ type: String, trim: true, default: 'шт', maxlength: 20 }) unit!: string;
  @Prop({ type: Number, min: 0 }) unitPrice?: number;
  @Prop({ type: Number, default: 0 }) total!: number;
}
const OfferItemSchema = SchemaFactory.createForClass(OfferItem);

@Schema({ _id: false })
export class OfferStatusEntry {
  @Prop({ type: String, required: true }) status!: string;
  @Prop({ type: Date, required: true }) at!: Date;
  @Prop({ type: String }) by?: string;
}
const OfferStatusEntrySchema = SchemaFactory.createForClass(OfferStatusEntry);

@Schema({ _id: false })
export class OfferVersion {
  @Prop({ type: String }) reason?: string;
  @Prop({ type: Date, required: true }) at!: Date;
  @Prop({ type: String }) by?: string;
  @Prop({ type: Object, required: true }) snapshot!: Record<string, unknown>;
}
const OfferVersionSchema = SchemaFactory.createForClass(OfferVersion);

/**
 * Коммерческое предложение (КП-1). Только data-core: CRM-овские `quotations` не трогаем.
 * Номер — счётчик `CommercialOffer` («КП-…»), как у `POST /showcase/kp`.
 */
@Schema({ timestamps: true, collection: 'commercialoffers' })
export class CommercialOffer {
  /** Макет новых ручных КП. Отсутствие значения оставляет прежнюю печать. */
  @Prop({ type: String, enum: ['classic', 'compact', 'photo'] }) pdfStyle?: 'classic' | 'compact' | 'photo';
  @Prop({ type: Object }) layout?: OfferLayoutDto;
  /** Внутренний журнал возобновления явной конверсии; наружу не выдаётся. */
  @Prop({ type: Object }) orderConversion?: Record<string, unknown>;
  @Prop({ type: String, maxlength: 100 }) sourceNumber?: string | null;
  @Prop({ type: LegalBundleSchema }) legal?: Record<string, unknown>;
  @Prop({ type: Number, min: 0 }) legalVersion?: number;
  @Prop({ type: [LegalReceiptSchema], default: undefined }) legalReceipts?: Array<Record<string, unknown>>;
  @Prop({ type: [LegalHistorySchema], default: undefined }) legalHistory?: Array<Record<string, unknown>>;
  @Prop({ type: String }) intakeUid?: string;
  @Prop({ type: String }) intakeKey?: string;
  @Prop({ type: String }) intakeHash?: string;
  @Prop({ type: Number, min: 0 }) agreedTotal?: number;
  @Prop({ type: [LegalReceiptSchema], default: undefined }) linkReceipts?: Array<Record<string, unknown>>;

  @Prop({ type: String, required: true, index: true }) number!: string;
  @Prop({ type: Date, required: true }) date!: Date;
  @Prop({ type: Date }) validUntil?: Date;
  @Prop({ type: Types.ObjectId, required: true }) companyId!: Types.ObjectId;
  @Prop({ type: String, required: true, trim: true, maxlength: 300 }) customer!: string;
  @Prop({ type: Types.ObjectId }) counterpartyId?: Types.ObjectId;
  @Prop({ type: String, trim: true, maxlength: 300 }) title?: string;
  @Prop({ type: String, enum: OFFER_STATUSES, default: 'draft', index: true }) status!: OfferStatus;
  @Prop({ type: [OfferItemSchema], default: [] }) items!: OfferItem[];
  @Prop({ type: Number, default: 0 }) total!: number;
  @Prop({ type: Number, min: 0, max: 100 }) prepaymentPercent?: number;
  @Prop({ type: Number, min: 0 }) productionDays?: number;
  @Prop({ type: Number, min: 0 }) deliveryDays?: number;
  @Prop({ type: String, trim: true, maxlength: 3000 }) terms?: string;
  @Prop({ type: String, trim: true, maxlength: 2000 }) notes?: string;
  /** Фон страницы 1 / страниц 2+: id из `offerbackgrounds`; пусто — по умолчанию; «none» у фона 2 — белая страница. */
  @Prop({ type: String }) bg1Id?: string;
  @Prop({ type: String }) bg2Id?: string;
  /** Объект (стройка, площадка) — печатается под заказчиком. */
  @Prop({ type: String, trim: true, maxlength: 500 }) objectName?: string;
  /** НДС: пусто — по ставке нашей фирмы (organizations.vatRate > 0 — с НДС). */
  @Prop({ type: String, enum: ['with', 'without'] }) vatMode?: 'with' | 'without';
  @Prop({ type: Number, min: 0, max: 30 }) vatRate?: number;
  /** Доставка до объекта: пусто — строку не печатаем. */
  @Prop({ type: String, enum: ['included', 'excluded'] }) delivery?: 'included' | 'excluded';
  /** КП, с которого сделана копия для другой фирмы. */
  @Prop({ type: Types.ObjectId }) copyOf?: Types.ObjectId;
  /** Карточка выпущена непосредственно из проекта. */
  @Prop({ type: Types.ObjectId }) offerProjectId?: Types.ObjectId;
  /** Копия наследует доступ к исходному проекту, но не его согласование. */
  @Prop({ type: Types.ObjectId }) sourceOfferProjectId?: Types.ObjectId;
  /** Пакет КП от нескольких фирм (C071): общий id у исходного и копий; sparse. */
  @Prop({ type: String, sparse: true, index: true }) packId?: string;
  /** Заказ, созданный из КП (этап 2). */
  @Prop({ type: Types.ObjectId }) orderId?: Types.ObjectId;
  /** Снимки до правки после «Отправлено» / «Принято». */
  @Prop({ type: [OfferVersionSchema], default: [] }) versions!: OfferVersion[];
  @Prop({ type: [OfferStatusEntrySchema], default: [] }) statusHistory!: OfferStatusEntry[];
  @Prop({ type: Date, default: null }) deletedAt?: Date | null;
  @Prop({ type: Date }) createdAt?: Date;
  @Prop({ type: Date }) updatedAt?: Date;
}
export const CommercialOfferSchema = SchemaFactory.createForClass(CommercialOffer);
CommercialOfferSchema.index({ intakeUid: 1 }, { name: 'c164_offer_intake_uid', unique: true, partialFilterExpression: { intakeUid: { $type: 'string' } } });
CommercialOfferSchema.index({ intakeKey: 1 }, { name: 'c164_offer_intake_key', unique: true, partialFilterExpression: { intakeKey: { $type: 'string' } } });
CommercialOfferSchema.index({ deletedAt: 1, date: -1 });
CommercialOfferSchema.index({ copyOf: 1 }, { sparse: true });

/** Загруженный фон КП. `file` — ссылка `/uploads/offers/<имя>`. */
@Schema({ softDelete: false, timestamps: true, collection: 'offerbackgrounds' })
export class OfferBackground {
  @Prop({ type: String, required: true, trim: true, maxlength: 100 }) name!: string;
  @Prop({ type: Number, required: true, enum: [1, 2] }) page!: 1 | 2;
  @Prop({ type: String, required: true }) file!: string;
  @Prop({ type: Boolean, default: false }) isDefault!: boolean;
  /** Бланк нашей компании (К11): нет — общий фон. «По умолчанию» — своё у каждой компании. */
  @Prop({ type: Types.ObjectId, default: null }) companyId?: Types.ObjectId | null;
  /** Зона текста бланка — доли высоты страницы (верх 0–0.6, низ 0.4–0.95); пусто — как раньше (offer-layout ZONE_*). */
  @Prop({ type: Number, min: 0, max: 0.6, default: null }) textTop?: number | null;
  @Prop({ type: Number, min: 0.4, max: 0.95, default: null }) textBottom?: number | null;
  /** Стандартные тексты фирмы: подставляются в «Условия» нового КП. */
  @Prop({ type: String, maxlength: 3000, default: null }) defaultTerms?: string | null;
}
export const OfferBackgroundSchema = SchemaFactory.createForClass(OfferBackground);
