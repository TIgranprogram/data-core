import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsMongoId, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

export const MAX_BASKET_QTY = 1_000_000_000;

class BasketPipeDto {
  @ApiPropertyOptional({ enum: ['pieces', 'metres'], nullable: true }) @IsOptional() @IsIn(['pieces', 'metres']) unitMode?: 'pieces' | 'metres' | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0.000001) @Max(MAX_BASKET_QTY) lengthM?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 100) material?: string | null;
}

export class BasketRowDto {
  @ApiPropertyOptional({ description: 'Ключ ранее сохранённой строки корзины' }) @IsOptional() @IsMongoId() rowId?: string;
  @ApiProperty() @IsMongoId() materialId!: string;
  @ApiProperty() @IsNumber() @Min(0.000001) @Max(MAX_BASKET_QTY) qty!: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 500) name?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 100) article?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 50) unit?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) category?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) type?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 100) grade?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsMongoId() supplierId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) supplierName?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0.000001) @Max(MAX_BASKET_QTY) orderLengthM?: number | null;
  @ApiPropertyOptional({ type: BasketPipeDto, nullable: true }) @IsOptional() @IsObject() @ValidateNested() @Type(() => BasketPipeDto) pipe?: BasketPipeDto | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 2000) note?: string | null;
}

class BasketRowsDto {
  @ApiProperty({ type: [BasketRowDto], maxItems: 200 })
  @IsArray() @IsObject({ each: true }) @ArrayMaxSize(200, { message: 'В корзине может быть до 200 позиций из каталога' }) @ValidateNested({ each: true }) @Type(() => BasketRowDto) rows!: BasketRowDto[];
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) name?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsMongoId() productId?: string | null;
}

export class CreateBasketDto extends BasketRowsDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() clientUid?: string;
}

export class BasketLinkedEditDto {
  @ApiProperty() @IsMongoId() requestId!: string;
  @ApiPropertyOptional({ type: Number, nullable: true }) @IsOptional() @IsNumber() expectedQty?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsMongoId() expectedSupplierId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0.000001) @Max(MAX_BASKET_QTY) qty?: number;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsMongoId() supplierId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() detach?: boolean;
}

export class UpdateBasketDto extends PartialType(BasketRowsDto, { skipNullProperties: false }) {
  @ApiPropertyOptional({ type: [BasketLinkedEditDto], maxItems: 500 })
  @IsOptional() @IsArray() @IsObject({ each: true }) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => BasketLinkedEditDto)
  linkedEdits?: BasketLinkedEditDto[];
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
}

class BasketSubmitLineDto {
  @ApiProperty() @IsMongoId() materialId!: string;
  @ApiProperty() @IsNumber() @Min(0.000001) @Max(MAX_BASKET_QTY) qty!: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsMongoId() supplierId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 2000) note?: string;
}

class BasketRevisionDto {
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
}

export class SubmitBasketDto extends BasketRevisionDto {
  @ApiProperty({ type: [BasketSubmitLineDto], minItems: 1, maxItems: 200 })
  @IsArray() @IsObject({ each: true }) @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BasketSubmitLineDto) items!: BasketSubmitLineDto[];
}

export class OrderBasketDto extends BasketRevisionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() operationId!: string;
  @ApiProperty({ enum: ['all', 'supplier', 'unassigned', 'requests', 'catalog'] })
  @IsIn(['all', 'supplier', 'unassigned', 'requests', 'catalog']) selection!: 'all' | 'supplier' | 'unassigned' | 'requests' | 'catalog';
  @ApiPropertyOptional({ description: 'Обязателен при выборе одного поставщика' }) @IsOptional() @IsMongoId() supplierId?: string;
  @ApiProperty({ type: [BasketSubmitLineDto], maxItems: 200 })
  @IsArray() @IsObject({ each: true }) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BasketSubmitLineDto) items!: BasketSubmitLineDto[];
  @ApiPropertyOptional({ type: [String], maxItems: 500 })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsMongoId({ each: true }) requestIds?: string[];
  @ApiPropertyOptional({ minimum: 0, maximum: 199, description: 'Индекс сохранённой строки при selection=catalog' })
  @IsOptional() @IsInt() @Min(0) @Max(199) rowIndex?: number;
  @ApiPropertyOptional({ enum: ['attachToDraft'] }) @IsOptional() @IsIn(['attachToDraft']) mode?: 'attachToDraft';
  @ApiPropertyOptional() @IsOptional() @IsMongoId() targetInvoiceId?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER - 1) targetVersion?: number;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200)
  @IsMongoId({ each: true }) targetRequestIds?: string[];
  @ApiPropertyOptional({ type: [Number], description: 'Точные индексы каталожных строк группы при добавлении в черновик' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) @Min(0, { each: true }) @Max(199, { each: true }) rowIndexes?: number[];
}

export class OrderBasketResultDto {
  @ApiProperty({ format: 'uuid' }) operationId!: string;
  @ApiProperty() revision!: number;
  @ApiProperty({ description: 'Число оставшихся строк сохранённой корзины' }) remaining!: number;
  @ApiProperty({ type: [String] }) requestIds!: string[];
  @ApiProperty({ type: [String] }) invoiceIds!: string[];
}

class BasketMoveEndpointDto {
  @ApiProperty() @IsMongoId() id!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
}

export class BasketRequestMoveDto {
  @ApiProperty({ type: [String], maxItems: 500 })
  @IsArray() @ArrayMaxSize(500) @IsMongoId({ each: true }) requestIds!: string[];
  @ApiPropertyOptional({ type: [Number], description: 'Точные индексы каталожных строк исходной корзины' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) @Min(0, { each: true }) @Max(199, { each: true }) rowIndexes?: number[];
  @ApiPropertyOptional({ nullable: true, description: 'Указать при переносе всей группы; null — без поставщика' })
  @IsOptional() @IsMongoId() supplierId?: string | null;
  @ApiPropertyOptional({ type: BasketMoveEndpointDto })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => BasketMoveEndpointDto) source?: BasketMoveEndpointDto;
  @ApiPropertyOptional({ type: BasketMoveEndpointDto })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => BasketMoveEndpointDto) target?: BasketMoveEndpointDto;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() newBasketUid?: string;
}

export class BasketRequestMoveResultDto {
  @ApiPropertyOptional() sourceId?: string;
  @ApiPropertyOptional() targetId?: string;
  @ApiProperty({ type: [String] }) requestIds!: string[];
  @ApiPropertyOptional({ type: [Number] }) rowIndexes?: number[];
}

export class ReturnBasketDetachInvoiceDto {
  @ApiProperty() @IsMongoId() id!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) version!: number;
}

export class ReturnBasketOrderDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() operationId!: string;
  @ApiPropertyOptional({ type: ReturnBasketDetachInvoiceDto })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => ReturnBasketDetachInvoiceDto)
  detachInvoice?: ReturnBasketDetachInvoiceDto;
}

export class ReturnBasketOrderResultDto {
  @ApiProperty() basketId!: string;
  @ApiProperty({ format: 'uuid' }) operationId!: string;
  @ApiProperty({ type: [String] }) requestIds!: string[];
}
