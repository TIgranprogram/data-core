import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsMongoId, IsNumber, IsObject, IsString, Matches, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { INVOICE_CURRENCIES } from './invoice-financials';

const optional = () => ValidateIf((_dto, value) => value !== undefined);
const digest = /^[a-f0-9]{64}$/;
const day = /^\d{4}-\d{2}-\d{2}$/;
// Принимаем только реквизиты. Ссылок, путей и поля для переписки в журнале нет.
const label = /^(?!.*(?:[a-z][a-z0-9+.-]*:\/\/|https?:|www\.|(?:^|[\s/])[\p{L}\d._-]+\.[\p{L}]{2,}(?:[/?#]|$)|[\\@\u0000-\u001f]))(?=.*\S).+$/iu;
const issues = ['company', 'lines', 'material', 'mismatch', 'gap', 'skipped'] as const;
export const IMPORT_LINE_KINDS = ['goods', 'service', 'advance', 'rent', 'delivery'] as const;

export class SupplyImportLineDto {
  @ApiProperty() @Matches(label) @MaxLength(500) title!: string;
  @ApiPropertyOptional() @optional() @Matches(label) @MaxLength(100) article?: string;
  @ApiProperty() @Matches(label) @MaxLength(50) unit!: string;
  @ApiProperty() @IsNumber() @Min(0) quantity!: number;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) price!: number;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount!: number;
  @ApiPropertyOptional() @optional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) vat?: number;
}

export class SupplyImportRegisterDto {
  @ApiProperty({ enum: ['incoming-invoice'] }) @IsIn(['incoming-invoice']) kind!: 'incoming-invoice';
  @ApiProperty() @Matches(/^[A-Z][A-Z0-9_-]{1,39}$/) source!: string;
  @ApiProperty({ description: 'SHA-256 группы, сообщения и вложения. Для MAX_WEB — SHA-256 JSON-массива из MAX_WEB, группы и SHA-256 оригинала' })
  @Matches(digest) sourceId!: string;
  @ApiProperty() @Matches(/^[\p{L}\d][\p{L}\d _«»()\-]{0,119}$/u) group!: string;
  @ApiPropertyOptional() @optional() @Matches(digest) sha256?: string;
  @ApiPropertyOptional() @optional() @Matches(/^[^\\/:?*"<>|@\u0000-\u001f]{1,200}$/u) fileName?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() companyId?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() supplierId?: string;
  @ApiPropertyOptional({ description: 'ИНН продавца из первичного документа для сверки со справочником' })
  @optional() @IsString() @MaxLength(32) supplierInn?: string;
  @ApiPropertyOptional({ description: 'Название продавца из первичного документа. Одного названия для привязки недостаточно' })
  @optional() @Matches(label) @MaxLength(256) supplierName?: string;
  @ApiPropertyOptional() @optional() @Matches(label) @MaxLength(200) number?: string;
  @ApiPropertyOptional() @optional() @Matches(day) date?: string;
  @ApiPropertyOptional({ enum: INVOICE_CURRENCIES }) @optional() @IsIn(INVOICE_CURRENCIES) currency?: string;
  @ApiPropertyOptional() @optional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount?: number;
  @ApiPropertyOptional() @optional() @IsIn(['included', 'excluded', 'none']) vatMode?: string;
  @ApiPropertyOptional() @optional() @IsIn([0, 5, 7, 10, 20, 22]) vatRate?: number;
  @ApiPropertyOptional() @optional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) vatAmount?: number;
  @ApiPropertyOptional({ type: [SupplyImportLineDto] }) @optional() @IsArray() @ArrayMaxSize(500)
  @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => SupplyImportLineDto) lines?: SupplyImportLineDto[];
  @ApiPropertyOptional({ enum: issues }) @optional() @IsIn(issues) issue?: typeof issues[number];
  @ApiPropertyOptional() @optional() @Matches(day) periodFrom?: string;
  @ApiPropertyOptional() @optional() @Matches(day) periodTo?: string;
  @ApiPropertyOptional({ description: 'Версия для уточнения неразобранного источника' })
  @optional() @Matches(digest) version?: string;
}

export class SupplyImportVersionDto {
  @ApiProperty() @Matches(digest) version!: string;
}

export class SupplyMaxHistoryDto extends SupplyImportVersionDto {
  @ApiProperty({ description: 'Подтверждаю, что счёт был оплачен и принят ранее' })
  @IsIn([true]) confirmHistory!: boolean;
  @ApiProperty({ description: 'Основание сверки без ссылок и переписки' })
  @Matches(label) @MaxLength(500) basis!: string;
}

export class SupplyImportClassifyDto extends SupplyImportVersionDto {
  @ApiProperty({ enum: IMPORT_LINE_KINDS, isArray: true, description: 'Подтверждённый вид каждой строки в порядке оригинала' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsIn(IMPORT_LINE_KINDS, { each: true })
  kinds!: string[];
}

export class SupplyImportArchiveDto extends SupplyImportVersionDto {
  @ApiProperty({ description: 'Подтвердить исторический оригинал без рабочих операций' })
  @IsIn([true]) confirmOriginal!: boolean;
}

export class SupplyImportLinkDto extends SupplyImportVersionDto {
  @ApiProperty() @IsMongoId() invoiceId!: string;
  @ApiPropertyOptional({ description: 'Явно подтвердить НДС только в оригинале полностью принятого счёта' })
  @optional() @IsIn([true]) historicalVat?: boolean;
}

export class SupplyImportItemDto extends SupplyImportVersionDto {
  @ApiProperty() @IsMongoId() id!: string;
}

export class SupplyImportSelectionDto {
  @ApiProperty({ type: [SupplyImportItemDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50)
  @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => SupplyImportItemDto) items!: SupplyImportItemDto[];
}

export class SupplyImportQueryDto {
  @ApiPropertyOptional() @optional() @IsIn(['all', 'review', 'duplicates', 'log']) view?: 'all' | 'review' | 'duplicates' | 'log';
  @ApiPropertyOptional() @optional() @Matches(/^[1-9]\d{0,7}$/) page?: string;
  @ApiPropertyOptional() @optional() @Matches(/^[1-9]\d{0,3}$/) limit?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() companyId?: string;
  @ApiPropertyOptional() @optional() @IsString() @MaxLength(40) source?: string;
  @ApiPropertyOptional() @optional() @IsString() @MaxLength(120) group?: string;
  @ApiPropertyOptional() @optional() @Matches(day) from?: string;
  @ApiPropertyOptional() @optional() @Matches(day) to?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() supplierId?: string;
  @ApiPropertyOptional() @optional() @IsString() @MaxLength(200) supplier?: string;
  @ApiPropertyOptional() @optional() @IsString() @MaxLength(200) number?: string;
  @ApiPropertyOptional() @optional() @IsIn(['paid', 'partial', 'unpaid', 'historical']) payment?: string;
  @ApiPropertyOptional() @optional() @IsIn(['received', 'partial', 'pending', 'historical']) receipt?: string;
  @ApiPropertyOptional() @optional() @IsIn(['1']) selection?: string;
  @ApiPropertyOptional() @optional() @IsIn(['1']) badge?: string;
}
