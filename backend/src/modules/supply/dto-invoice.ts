import { DIRECT_COST_CENTERS, type DirectCostCenter } from './cost-center';
import { INVOICE_CURRENCIES } from './invoice-financials';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsMongoId, IsNumber, IsOptional, IsPositive, IsString, Length, Min, Matches, IsUUID, IsObject, ValidateNested, ValidateIf } from 'class-validator';

export class CreateInvoicesDto {
  @ApiPropertyOptional({ description: 'Заявки, которые заказываем (id); делятся на счета по поставщику', type: [String] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) requestIds!: string[];
}

export class AddInvoiceRequestsDto {
  @ApiPropertyOptional({ description: 'Заявки, которые добавляем в этот счёт (id)', type: [String] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) requestIds!: string[];
  @ApiPropertyOptional({ description: 'Причина корректировки, обязательна для уже оплаченного счёта' })
  @IsOptional() @IsString() @Length(0, 500) reason?: string;
}

class DraftBasketQuantityDto {
  @ApiProperty() @IsMongoId() requestId!: string;
  @ApiProperty({ exclusiveMinimum: true, minimum: 0, description: 'Количество строки из открытой карточки. Если оно изменилось, сервер возвращает 409.' })
  @IsPositive() @IsNumber() expectedQty!: number;
  @ApiProperty({ exclusiveMinimum: true, minimum: 0 }) @IsPositive() @IsNumber() qty!: number;
}

class DraftBasketNewLineDto {
  @ApiProperty() @IsMongoId() materialId!: string;
  @ApiProperty({ exclusiveMinimum: true, minimum: 0 }) @IsPositive() @IsNumber() qty!: number;
  @ApiPropertyOptional({ maxLength: 2000, nullable: true }) @IsOptional() @IsString() @Length(0, 2000) notes?: string;
}

export class PatchInvoiceDraftCompositionDto {
  @ApiProperty({ type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1, description: 'Текущая версия карточки счёта, 0 для счёта без сохранённой версии' })
  @IsInt() @Min(0) version!: number;
  @ApiPropertyOptional({ type: [DraftBasketQuantityDto], maxItems: 200, nullable: true })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => DraftBasketQuantityDto)
  edits?: DraftBasketQuantityDto[];
  @ApiPropertyOptional({ type: [String], maxItems: 200, nullable: true, description: 'ID заявок, которые нужно отвязать от счёта' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsMongoId({ each: true })
  removeIds?: string[];
  @ApiPropertyOptional({ type: [DraftBasketNewLineDto], maxItems: 200, nullable: true, description: 'Новые заявки из каталога, поставщик берётся из счёта' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => DraftBasketNewLineDto)
  items?: DraftBasketNewLineDto[];
}

export class PatchInvoiceDraftBasketDto extends PatchInvoiceDraftCompositionDto {
  @ApiProperty({ description: 'ID исходной корзины' }) @IsMongoId() basketId!: string;
  @ApiProperty({ format: 'uuid', description: 'ID операции заказа из basketContext карточки счёта' }) @IsUUID() operationId!: string;
}

/** Обход блока администратором (ЗЯ-1b): без `confirm` — только план, с `confirm: true` и причиной — выполнение. */
export class AdminOverrideDto {
  @ApiPropertyOptional({ description: 'Подтверждение выполнения (false/нет — вернуть план без изменений)' })
  @IsOptional() @IsBoolean() confirm?: boolean;
  @ApiPropertyOptional({ description: 'Причина (от 3 символов), обязательна при confirm' })
  @IsOptional() @IsString() @Length(0, 500) reason?: string;
}

export class CorrectInvoiceSupplierDto {
  @ApiProperty({ description: 'ID нового поставщика' }) @IsMongoId() supplierId!: string;
  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Причина исправления (не менее 3 символов после обрезки пробелов)' })
  @IsString() @Length(3, 500) @Matches(/\S/) reason!: string;
  @ApiProperty({ minimum: 0, description: 'Версия из карточки счёта; 0 для старых счетов без версии' }) @IsInt() @Min(0) version!: number;
  @ApiProperty({ type: Boolean, allOf: [{ type: 'boolean', enum: [true] }], description: 'Явное подтверждение исправления' }) @IsIn([true]) confirmed!: true;
}

export class ReceiveInvoiceDto {
  @ApiPropertyOptional({ description: 'Какие заявки счёта принять (id); по умолчанию — все неполученные', type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsMongoId({ each: true }) requestIds?: string[];
  @ApiPropertyOptional({ description: 'Заказ для прямой поставки без прихода на склад; требует явно указать requestIds' })
  @IsOptional() @IsMongoId() directOrderId?: string;
  @ApiPropertyOptional({ enum: DIRECT_COST_CENTERS, description: 'Направление прямой поставки без заказа и без прихода на склад' })
  @IsOptional() @IsIn(DIRECT_COST_CENTERS) directCostCenter?: DirectCostCenter;
  @ApiPropertyOptional({ description: 'Название объекта или уточнение направления прямой поставки' })
  @IsOptional() @IsString() @Length(0, 200) directCostObject?: string;
}

export class InvoiceTaxDto {
  @ApiPropertyOptional({ enum: ['included', 'excluded', 'none', 'mixed'] }) @IsOptional() @IsIn(['included', 'excluded', 'none', 'mixed']) vatMode?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsIn([0, 5, 7, 10, 20, 22]) vatRate?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) declaredVatAmount?: number | null;
}
export class CreateInvoicePaymentDto {
  @ApiProperty() @IsString() @Length(1, 100) clientUid!: string;
  @ApiPropertyOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @ApiPropertyOptional() @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() amount!: number;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() payerCompanyId?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() sourceAmount?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 8 }) @IsPositive() exchangeRate?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) exchangeRateDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 300) exchangeRateSource?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsMongoId({ each: true }) fileIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 1000) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) version?: number;
}
export class VoidInvoicePaymentDto extends AdminOverrideDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) clientUid?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) version?: number;
}
/** Совместимый pay без тела; неизвестное непустое тело запрещено whitelist. */
export class LegacyPayInvoiceDto {}

export class AttachmentLineDto {
  @ApiProperty() @IsMongoId() id!: string;
  @ApiPropertyOptional({ exclusiveMinimum: true, minimum: 0, description: 'Новое количество позиции черновика без номера. Отсутствие сохраняет прежнее.' })
  @ValidateIf((_object, value) => value !== undefined) @IsPositive() @IsNumber() qty?: number;
  @ApiPropertyOptional({ description: 'Сумма строки в валюте документа; отсутствие сохраняет прежнюю' })
  @ValidateIf((_object, value) => value !== undefined) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount?: number;
}

export class InvoiceExtraFieldDto {
  @ApiProperty({ maxLength: 80 }) @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ maxLength: 1000 }) @IsString() @Length(1, 1000) value!: string;
}

export class InvoiceAttachmentDto {
  @ApiPropertyOptional({ type: [InvoiceExtraFieldDto], maxItems: 20, description: 'Дополнительные реквизиты организации. При отсутствии поля прежние значения сохраняются' })
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(20)
  @ValidateNested({ each: true }) @Type(() => InvoiceExtraFieldDto) extraFields?: InvoiceExtraFieldDto[];
  @ApiPropertyOptional({ description: 'Итог услуги доставки в валюте документа, включая НДС при наличии' })
  @ValidateIf((_object, value) => value !== undefined) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) deliveryAmount?: number;
  @ApiPropertyOptional({ description: 'Явно выбранный вид счёта из справочника invoiceTypes. Отсутствие сохраняет значения всех позиций' })
  @ValidateIf((_object, value) => value !== undefined) @IsString() @Length(1, 60) invoiceType?: string;
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsUUID() clientUid!: string;
  @ApiProperty({ type: [AttachmentLineDto] }) @IsArray() @ArrayMinSize(1)
  @ValidateNested({ each: true }) @Type(() => AttachmentLineDto) lines!: AttachmentLineDto[];
}

export class PatchInvoiceDto extends InvoiceTaxDto {
  @ApiPropertyOptional({ description: 'Версия ненумерованного черновика для смены поставщика из корзины. Передаётся только вместе с supplierId.' })
  @ValidateIf((_object, value) => value !== undefined) @IsInt() @Min(0) draftVersion?: number;
  @ApiPropertyOptional({ type: InvoiceAttachmentDto, description: 'С issue=true привязывает исходный черновик с суммами строк одной операцией' })
  @ValidateIf((_object, value) => value !== undefined) @IsObject() @ValidateNested() @Type(() => InvoiceAttachmentDto) attachment?: InvoiceAttachmentDto;
  @ApiPropertyOptional({ enum: INVOICE_CURRENCIES }) @IsOptional() @IsIn(INVOICE_CURRENCIES) currency?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 100) currencyName?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 8 }) @IsPositive() exchangeRate?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 10) exchangeRateDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 300) exchangeRateSource?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) confirmedAmountRub?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 1000) conversionNote?: string;

  @ApiPropertyOptional({ description: 'Дата доставки, пустая строка очищает поле' }) @IsOptional() @IsString() @Length(0, 30) deliveryDate?: string;
  @ApiPropertyOptional({ description: 'Примечание к счёту' }) @IsOptional() @IsString() @Length(0, 1000) note?: string;
  @ApiPropertyOptional({ description: '№ счёта' }) @IsOptional() @IsString() @Length(0, 100) no?: string;
  @ApiPropertyOptional({ description: 'Дата счёта ГГГГ-ММ-ДД или ДД.ММ.ГГГГ' }) @IsOptional() @IsString() @Length(0, 30) date?: string;
  @ApiPropertyOptional({ description: 'Сумма счёта, ₽ (производная от строк; принимать равной сумме строк)' }) @IsOptional() @IsNumber() @Min(0) amount?: number;
  @ApiPropertyOptional({ description: 'Плательщик — наша компания (id организации); "" — снять' }) @IsOptional() @IsString() @Length(0, 30) payerCompanyId?: string;
  @ApiPropertyOptional({ description: 'Поставщик (id организации) — переносится во все заявки; после оплаты нужна причина, после фактического платежа или приёмки заблокирован' }) @IsOptional() @IsString() @Length(1, 30) supplierId?: string;
  @ApiPropertyOptional({ description: 'Причина смены поставщика оплаченного счёта, фиксируется в журнале' }) @IsOptional() @IsString() @Length(0, 500) reason?: string;
  @ApiPropertyOptional({ description: 'Договор поставщика (id из /supply/contracts, того же поставщика, не закрытый); "" — снять' }) @IsOptional() @IsString() @Length(0, 30) contractId?: string;
  @ApiPropertyOptional({ description: 'Файлы счёта (id из POST /api/photos/upload) — весь список', type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsMongoId({ each: true }) fileIds?: string[];
  @ApiPropertyOptional({ description: 'true — «Счёт выставлен»: нужны №, дата и сумма' }) @IsOptional() @IsBoolean() issue?: boolean;
  @ApiPropertyOptional({ description: 'Причина, если счёт с таким № у поставщика уже есть, но нужен отдельный' }) @IsOptional() @IsString() @Length(0, 200) duplicateReason?: string;
}

export class PatchInvoiceLineDto extends InvoiceTaxDto {
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 8 }) @Min(0) sourceUnitPrice?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) sourceLineAmount?: number;

  @ApiPropertyOptional({ description: 'Цена за единицу, ₽ (сумма строки = unitPrice × количество)' })
  @IsOptional() @IsNumber() @Min(0) unitPrice?: number;
  @ApiPropertyOptional({ description: 'Сумма строки, ₽ (цена за единицу пересчитывается обратно)' })
  @IsOptional() @IsNumber() @Min(0) lineAmount?: number;
  @ApiPropertyOptional({ description: 'Количество (> 0); без цены сохраняется прежняя цена за единицу, сумма строки пересчитывается' })
  @IsOptional() @IsNumber() @IsPositive() qty?: number;
  @ApiPropertyOptional({ description: 'Ожидаемая версия счёта — оптимистичная блокировка (не совпала → 409)' })
  @IsOptional() @IsInt() @Min(0) version?: number;
  @ApiPropertyOptional({ description: 'Причина корректировки, обязательна для уже оплаченного счёта' })
  @IsOptional() @IsString() @Length(0, 500) reason?: string;
}

export const MERGE_STRATEGIES = ['append', 'mergeSameRequest', 'replaceLines'] as const;
export type MergeStrategy = (typeof MERGE_STRATEGIES)[number];

export class MergeInvoicesDto {
  @ApiPropertyOptional({ description: 'Счёт, в который объединяем (id)' })
  @IsMongoId() targetId!: string;
  @ApiPropertyOptional({ description: 'append — добавить все строки; mergeSameRequest — убрать одинаковые заявки в корзину (при наличии дублей только администратор); replaceLines — заменить строки цели', enum: MERGE_STRATEGIES })
  @IsOptional() @IsIn(MERGE_STRATEGIES) strategy?: MergeStrategy;
  @ApiPropertyOptional({ enum: ['basketDraft'] }) @IsOptional() @IsIn(['basketDraft']) mode?: 'basketDraft';
  @ApiPropertyOptional() @ValidateIf(o => o.mode === 'basketDraft' || o.sourceVersion !== undefined)
  @IsInt() @Min(0) sourceVersion?: number;
  @ApiPropertyOptional() @ValidateIf(o => o.mode === 'basketDraft' || o.targetVersion !== undefined)
  @IsInt() @Min(0) targetVersion?: number;
  @ApiPropertyOptional({ type: [String] }) @ValidateIf(o => o.mode === 'basketDraft' || o.sourceRequestIds !== undefined)
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) sourceRequestIds?: string[];
  @ApiPropertyOptional({ type: [String] }) @ValidateIf(o => o.mode === 'basketDraft' || o.targetRequestIds !== undefined)
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) targetRequestIds?: string[];
  @ApiPropertyOptional() @ValidateIf(o => o.mode === 'basketDraft' || o.operationId !== undefined)
  @IsUUID() operationId?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200)
  @IsMongoId({ each: true }) moveRequestIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsMongoId() sourceBasketId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() sourceOperationId?: string;
}

export class AttachFreeInvoiceDraftDto {
  @ApiPropertyOptional({ description: 'Исходная корзина заказанных позиций без счёта' })
  @ValidateIf(o => o.sourceBasketId !== undefined || o.sourceOperationId !== undefined) @IsMongoId() sourceBasketId?: string;
  @ApiPropertyOptional({ description: 'Операция заказа из этой корзины' })
  @ValidateIf(o => o.sourceBasketId !== undefined || o.sourceOperationId !== undefined) @IsUUID() sourceOperationId?: string;
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsUUID() operationId!: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) requestIds!: string[];
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) targetRequestIds!: string[];
}

export class ReturnInvoiceBasketLinesDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() sourceBasketId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() sourceOperationId?: string;
  @ApiProperty() @IsUUID() operationId!: string;
  @ApiProperty() @IsInt() @Min(0) sourceVersion!: number;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) sourceRequestIds!: string[];
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsMongoId({ each: true }) moveRequestIds!: string[];
  @ApiPropertyOptional() @IsOptional() @IsMongoId() targetBasketId?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) targetRevision?: number;
}

/** Подтверждение полной оплаты без выдуманной даты. Сумма берётся из счёта. */
export class UndatedInvoicePaymentDto {
  @ApiProperty() @IsString() @Length(1, 100) clientUid!: string;
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsString() @Length(3, 1000) reason!: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsMongoId({ each: true }) fileIds?: string[];
}
export class RevokeUndatedInvoicePaymentDto {
  @ApiProperty() @IsString() @Length(1, 100) clientUid!: string;
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty() @IsString() @Length(3, 1000) reason!: string;
}
