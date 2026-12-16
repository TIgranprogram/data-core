/**
 * ОБЩАЯ КОЛЛЕКЦИЯ единой базы: копия схемы из CRM kppdf (D:kppdf-8.0ackend/src/modules/supply/supply-request.schema.ts).
 * Менять только синхронно в обоих репозиториях (docs/UNIFY-SUPPLY-WAREHOUSE.md).
 */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import type { SupplyReceiveReplay } from './supply-receive-replay';

export type SupplyRequestStatus =
  | 'in_progress'
  | 'requested'
  | 'ordered'
  | 'received'
  | 'cancelled';

export type SupplyRequestPriority = 'urgent' | 'normal' | 'low';

export type SupplyRequestDocument = HydratedDocument<SupplyRequest>;

/**
 * TZ-SUPPLY-305 — строка быстрого заказа снабжения.
 *
 * Отдельная коллекция от `SupplyTask` (реестр): `SupplyTask.orderId` required,
 * а быстрый заказ может существовать без привязки к заказу. Справочники
 * (категория/материал/поставщик/контакт/наша компания) — ObjectId ref'ы на
 * уже существующие сущности; статья/цвет/ссылку храним snapshot'ом строки.
 *
 * Статусы и приоритет — строковый enum (канон sibling-модуля SupplyTask), не
 * EntityStatus: статусы фиксированы и совпадают с UI-моком 304/309.
 */
@Schema({ collection: 'supplyrequests', timestamps: true })
export class SupplyRequest {
  @Prop({ type: Boolean }) orderInWork?: boolean;
  /** Сверка MAX записана в одной транзакции со счётом, без изменения paid и status. */
  @Prop({ type: Boolean }) maxHistory?: boolean;
  @Prop({ type: Date }) maxHistoryAt?: Date;
  @Prop({ type: Types.ObjectId, select: false }) maxHistoryBy?: Types.ObjectId;
  @Prop({ type: String, select: false }) maxHistoryBasis?: string;

  /** Свободное наименование — обязательно, когда нет materialId. */
  @Prop({ trim: true })
  title?: string;

  @Prop({ type: Types.ObjectId, ref: 'Category', index: true })
  categoryId?: Types.ObjectId;

  /** Статья расхода (подстатья из `expensearticles`, только data-core; CRM поле игнорирует) — «Деньги → По статьям». */
  @Prop({ type: Types.ObjectId })
  articleId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Material', index: true })
  materialId?: Types.ObjectId;

  /** Snapshot артикула материала (без повторного join в списке). */
  @Prop({ trim: true })
  article?: string;

  /** Выбранный цвет строки — одно из значений `Material.colors`. */
  @Prop({ trim: true })
  color?: string;

  @Prop({ trim: true })
  productUrl?: string;

  @Prop({ type: Types.ObjectId, ref: 'Organization', index: true })
  supplierId?: Types.ObjectId;

  @Prop({ trim: true })
  supplierName?: string;

  /** Поля Data Core: сохраняют исторического контрагента при явном исправлении счёта. */
  @Prop({ type: Object })
  receiptSupplier?: { supplierId: Types.ObjectId | null; supplierName: string | null };

  @Prop({ type: Object })
  legacyPaymentSupplier?: { supplierId: Types.ObjectId | null; supplierName: string | null };

  /** TZ-SUPPLY-312 — owning organization; new writes are always scoped. */
  @Prop({ type: Types.ObjectId, ref: 'Organization', required: false, index: true })
  organizationId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'OrganizationContact', index: true })
  supplierContactId?: Types.ObjectId;

  /** Наша компания / юрлицо-покупатель. */
  @Prop({ type: Types.ObjectId, ref: 'Organization' })
  companyId?: Types.ObjectId;

  /** Кто просил (участок/отдел) — v1 свободный текст. */
  @Prop({ trim: true })
  requestedBy?: string;

  @Prop({ type: Types.ObjectId, ref: 'Order', index: true })
  orderId?: Types.ObjectId;

  /** Free-text «заказчик/участок» when no matching Order — XOR with `orderId`. */
  @Prop({ trim: true })
  orderLabel?: string;

  @Prop({ required: true, default: 1, min: 0 })
  qty!: number;

  /** TZ-NX-SUPPLY-S4-RECEIVE-TO-STOCK — actual received qty (may differ from planned `qty`). */
  @Prop({ min: 0 })
  receivedQty?: number;

  /** Плановое количество до первого прихода по счёту, даже если qty теперь хранит остаток. */
  @Prop({ min: 0 })
  receiptOrderedQty?: number;

  @Prop({ trim: true })
  unit?: string;

  @Prop({ type: Date })
  neededBy?: Date;

  @Prop({
    enum: ['in_progress', 'requested', 'ordered', 'received', 'cancelled'],
    default: 'in_progress',
    index: true,
  })
  status!: SupplyRequestStatus;

  @Prop({ enum: ['urgent', 'normal', 'low'], default: 'normal' })
  priority!: SupplyRequestPriority;

  @Prop({ trim: true })
  notes?: string;

  @Prop({ min: 0 })
  priceHint?: number;

  @Prop({ min: 0 })
  lineTotal?: number;

  @Prop({ type: Date })
  supplierOrderDate?: Date;

  @Prop({ trim: true })
  responsible?: string;

  /** ЗО-5: ответственный — сотрудник (persons). Текст responsible при смене заполняется ФИО (его читает CRM). */
  @Prop({ type: Types.ObjectId, index: true, sparse: true })
  responsibleId?: Types.ObjectId;

  /** TZ-SUPPLY-BE-INVOICE-DELIVERY — счёт/доставка, независимы от status. */
  @Prop({ trim: true })
  invoiceNo?: string;

  @Prop({ trim: true })
  deliveryNote?: string;

  /** Отдельный флаг оплаты — не совпадает со `status` (received ≠ paid). */
  @Prop({ default: false })
  paid!: boolean;

  @Prop({ type: Date })
  paidAt?: Date;

  /** Кто создал заявку — проставляется сервером на create, с клиента не меняется. */
  @Prop({ type: Types.ObjectId, ref: 'User', index: true })
  createdBy?: Types.ObjectId;

  /** При статусе «Заказано» и наличии orderId+materialId — spawn'нутая задача реестра. */
  @Prop({ type: Types.ObjectId, ref: 'SupplyTask', index: true })
  linkedSupplyTaskId?: Types.ObjectId;

  /** Номер заявки (как «№» в таблице снабжения). */
  @Prop({ index: true, sparse: true })
  num?: number;

  /** Дата заявки (как «Дата» в таблице; createdAt — дата записи в базу). */
  @Prop({ type: Date })
  requestDate?: Date;

  /** Дата счёта поставщика (2026-10-19: платёжный календарь — расход ложится на эту дату). Необязательное, общее с kppdf. */
  @Prop({ type: Date, index: true, sparse: true })
  invoiceDate?: Date;

  /** Колонки таблицы, для которых в схеме ещё нет поля (тип/дата счёта и т.п.) — переносятся как есть. */
  @Prop({ type: Object })
  sheetExtra?: Record<string, unknown>;

  // ── Общие поля единой базы (data-core ↔ kppdf), добавлены 2026-10-18 ──
  /** Ключ записи, созданной клиентом (приложение «Склад · Снабжение», офлайн-очередь) — защита от дублей при повторной отправке. */
  @Prop({ index: true, sparse: true })
  clientUid?: string;

  /** Синхронизация Google-таблиц (data-core sheets-sync): откуда строка и её отпечаток. */
  @Prop({ index: true, sparse: true })
  sheetSource?: string;

  @Prop()
  sheetKey?: string;

  @Prop()
  syncHash?: string;

  /** Правлено в приложении (data-core, 2026-10-19): синхронизация таблиц такую запись больше не перезаписывает. */
  @Prop()
  editedInApp?: boolean;

  /** Заказ заказчика data-core (`salesorders`) и его позиция (`incomes`) — поле только data-core; `orderId` занят CRM. */
  @Prop({ type: Types.ObjectId, index: true, sparse: true })
  salesOrderId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId })
  purchaseProductId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId })
  salesOrderLineId?: Types.ObjectId;

  /** Направление затрат (cost-center.ts): workshop | office | smr | order — поле data-core. */
  @Prop()
  costCenter?: string;

  /** Объект (для СМР) или уточнение направления. */
  @Prop()
  costObject?: string;

  /** Куда получено: stock — приход на склад; direct — сразу в работу / в офис / на объект (без склада). */
  @Prop()
  receivedTo?: string;

  /** Ключ повтора приёмки DataCore. Заполняется только для операций с clientUid. */
  @Prop({ type: String, default: undefined, select: false })
  receiveUid?: string;

  /** Квитанция полной складской приёмки. Имя также скрывает её значения в сырых таблицах. */
  @Prop({ type: Object, default: undefined, select: false })
  privateReceiveReplay?: SupplyReceiveReplay;

  /** Счёт поставщика (supplyinvoices) — поле только data-core; CRM его не знает. */
  @Prop({ type: Types.ObjectId, index: true, sparse: true })
  invoiceId?: Types.ObjectId;

  /** Этот черновик получил заявку напрямую из свободного «Формировать». */
  @Prop({ type: Types.ObjectId })
  freeDraftOriginInvoiceId?: Types.ObjectId;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  @Prop({ type: Date })
  createdAt?: Date;

  @Prop({ type: Date })
  updatedAt?: Date;
}

export const SupplyRequestSchema = SchemaFactory.createForClass(SupplyRequest);
SupplyRequestSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
