import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, ValidateIf, ValidateNested, IsDateString, IsDefined, IsMongoId, IsNumber, IsOptional, IsString, Length, Min, IsIn, IsBoolean } from 'class-validator';

export class SupplyRequestDto {
  @ApiPropertyOptional({ description: 'Наименование' }) @IsOptional() @IsString() @Length(0, 500) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) qty?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 30) unit?: string;
  @ApiPropertyOptional({ description: '№ заявки (пусто — следующий)' }) @IsOptional() @IsNumber() num?: number;
  @ApiPropertyOptional({ description: 'Дата заявки, ISO' }) @IsOptional() @IsDateString() requestDate?: string;
  @ApiPropertyOptional({ type: String, description: 'Плановая дата поставки, ISO. null очищает дату', nullable: true })
  @IsOptional() @IsDateString({ strict: true }) neededBy?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsMongoId() categoryId?: string;
  @ApiPropertyOptional({ description: 'Статья расхода (id подстатьи из /expense-articles); null или "" — снять', nullable: true }) @IsOptional() @IsString() @Length(0, 30) articleId?: string | null;
  @ApiPropertyOptional({ description: 'Категория по названию (создаётся, если нет)' }) @IsOptional() @IsString() @Length(0, 100) categoryName?: string;
  @ApiPropertyOptional({ description: 'Позиция склада (материал)' }) @IsOptional() @IsMongoId() materialId?: string;
  @ApiPropertyOptional({ description: 'Поставщик по названию (организация создаётся, если нет)' }) @IsOptional() @IsString() @Length(0, 200) supplierName?: string;
  // 2026-11-10: «+ Новая заявка» из счёта шлёт поставщика счёта по id — без поля 400 «supplierId: лишнее поле» (сервис его уже принимает)
  @ApiPropertyOptional({ description: 'Поставщик (organizations.id); важнее supplierName' }) @IsOptional() @IsMongoId() supplierId?: string;
  @ApiPropertyOptional({ description: 'Наша компания по названию' }) @IsOptional() @IsString() @Length(0, 200) companyName?: string;
  @ApiPropertyOptional({ description: 'Заказчик / участок' }) @IsOptional() @IsString() @Length(0, 300) orderLabel?: string;
  @ApiPropertyOptional({ description: 'Заказ заказчика (salesorders.id); "" — отвязать' }) @IsOptional() @IsString() @Length(0, 30) salesOrderId?: string;
  @ApiPropertyOptional({ description: 'Позиция заказа (incomes.id); "" — без позиции' }) @IsOptional() @IsString() @Length(0, 30) salesOrderLineId?: string;
  @ApiPropertyOptional({ description: 'Направление затрат: workshop (цех) | office (офис) | smr (СМР) | order (под заказ); "" — не указано' }) @IsOptional() @IsIn(['', 'workshop', 'office', 'smr', 'order']) costCenter?: string;
  @ApiPropertyOptional({ description: 'Объект СМР / уточнение' }) @IsOptional() @IsString() @Length(0, 200) costObject?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 200) requestedBy?: string;
  @ApiPropertyOptional({ description: 'Ответственный — сотрудник (persons.id); "" — снять. Текст responsible заполняется ФИО автоматически' }) @IsOptional() @IsString() @Length(0, 30) responsibleId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 100) article?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 100) color?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 1000) productUrl?: string;
  @ApiPropertyOptional({ description: 'Цена с НДС' }) @IsOptional() @IsNumber() @Min(0) priceHint?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 100) invoiceNo?: string;
  @ApiPropertyOptional({ description: 'Тип счёта: Счет на оплату, Счет-договор, УПД… (хранится в sheetExtra.invoiceType)' }) @IsOptional() @IsString() @Length(0, 60) invoiceType?: string;
  @ApiPropertyOptional({ description: 'Дата счёта ГГГГ-ММ-ДД; пустая строка — очистить' }) @IsOptional() @IsString() @Length(0, 30) invoiceDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 300) deliveryNote?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 2000) notes?: string;
  @ApiPropertyOptional({ description: '⏳ Ожидает / ✅ Заказать / ⚙️ В работе / 💰 Оплачено / ☑️ Получено / ❌ Отменено' }) @IsOptional() @IsString() @Length(0, 40) statusLabel?: string;
  @ApiPropertyOptional({ description: 'Срочно / Обычный / Низко' }) @IsOptional() @IsString() @Length(0, 40) priorityLabel?: string;
  @ApiPropertyOptional({ description: 'Фото заявки (id из POST /api/photos/upload) — весь список, по порядку; [] — убрать все', type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsMongoId({ each: true }) photoIds?: string[];
  @ApiPropertyOptional({ description: 'Ключ клиента — повтор не создаёт дубль' }) @IsOptional() @IsString() @Length(1, 100) clientUid?: string;
  @ApiPropertyOptional({ description: 'Причина (от 3 символов) — нужна администратору, когда он правит то, что заблокировано остальным; уходит в журнал' }) @IsOptional() @IsString() @Length(0, 500) reason?: string;
}

export class PatchSupplyRequestDto extends SupplyRequestDto {
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Прочитанное количество несвязанной заявки. null означает пустое значение. Передаётся только вместе с новым qty.' })
  @IsOptional() @IsNumber() expectedQty?: number | null;
}

/** Дополнительные поля только для POST /supply/requests. */
export class CreateSupplyRequestDto extends SupplyRequestDto {
  @ApiPropertyOptional({ description: 'Проверенная строка документа без создания номенклатуры. Обязательны clientUid, title, unit, qty, priceHint (сумма строки), supplierId, payerCompanyId, invoiceNo, invoiceDate (ГГГГ-ММ-ДД). Допускается salesOrderId.' })
  @ValidateIf((_, value) => value !== undefined) @IsBoolean() documentLine?: boolean;
  @ApiPropertyOptional({ description: 'Действующая наша компания для строки документа (organizations.id)' })
  @ValidateIf((_, value) => value !== undefined) @IsMongoId() payerCompanyId?: string;
}

export class SupplyPhotoDto {
  @ApiPropertyOptional({ description: 'id из POST /api/photos/upload' }) @IsMongoId() photoId!: string;
}

export class RestoreSupplyRequestNoteDto {
  @ApiProperty({ type: String, nullable: true, maxLength: 2000, description: 'Текущее примечание в открытой карточке' })
  @ValidateIf((_, value) => value !== null) @IsDefined() @IsString() @Length(0, 2000)
  expected!: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: 2000, description: 'Примечание для записи, null очищает поле' })
  @ValidateIf((_, value) => value !== null) @IsDefined() @IsString() @Length(0, 2000)
  value!: string | null;
}

export class RestoreSupplyRequestDeliveryNoteDto {
  @ApiProperty({ type: String, nullable: true, maxLength: 300, description: 'Текущий текст поля «Доставка» в открытой карточке' })
  @ValidateIf((_, value) => value !== null) @IsDefined() @IsString() @Length(0, 300)
  expected!: string | null;

  @ApiProperty({ type: String, nullable: true, maxLength: 300, description: 'Текст доставки для записи, null очищает поле' })
  @ValidateIf((_, value) => value !== null) @IsDefined() @IsString() @Length(0, 300)
  value!: string | null;
}

export class SupplyReceiveDto {
  @ApiPropertyOptional({ description: 'Поставить на склад (по умолчанию да); false — сразу в работу / офис / объект, без склада' }) @IsOptional() @IsBoolean() toStock?: boolean;
  @ApiPropertyOptional({ description: 'Куда пошло: workshop | office | smr | order' }) @IsOptional() @IsIn(['workshop', 'office', 'smr', 'order']) costCenter?: string;
  @ApiPropertyOptional({ description: 'Объект СМР / уточнение' }) @IsOptional() @IsString() @Length(0, 200) costObject?: string;
  @ApiPropertyOptional({ description: 'При новой приёмке должно быть больше нуля. По умолчанию — количество в заявке.' })
  @IsOptional() @IsNumber() @Min(0) qty?: number;
  @ApiPropertyOptional({ minLength: 1, maxLength: 100, description: 'Ключ операции приёмки. Для повтора полной складской приёмки заявки без счёта отправьте тот же ключ с теми же данными.' })
  @IsOptional() @IsString() @Length(1, 100) clientUid?: string;
  @ApiPropertyOptional({ description: 'Частично (ЗП.4): пришло меньше заказанного — заявка остаётся открытой на остаток' }) @IsOptional() @IsBoolean() partial?: boolean;
}

export class SupplyBulkLineDto {
  @ApiPropertyOptional({ description: 'Позиция склада (материал)' }) @IsMongoId() materialId!: string;
  @ApiPropertyOptional({ description: 'Количество, больше нуля' }) @IsNumber() @Min(0.000001) qty!: number;
  @ApiPropertyOptional({ description: 'Поставщик (organizations.id); пусто — из прошлых закупок' }) @IsOptional() @IsMongoId() supplierId?: string;
  @ApiPropertyOptional({ description: 'Примечание к заявке', maxLength: 2000 }) @IsOptional() @IsString() @Length(0, 2000) note?: string;
}

/** Заявки пачкой: по одной на строку; повтор с тем же clientUid не плодит дубли. */
export class SupplyBulkDto {
  @ApiPropertyOptional({ description: 'Ключ пачки; на заявку уходит «ключ:materialId»' }) @IsString() @Length(1, 60) clientUid!: string;
  @ApiPropertyOptional({ type: [SupplyBulkLineDto], description: '1–200 строк' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => SupplyBulkLineDto) items!: SupplyBulkLineDto[];
}
