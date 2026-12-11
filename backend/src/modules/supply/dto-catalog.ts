import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsMongoId, IsNumber, IsOptional, IsString, MaxLength, Min, ValidateNested } from 'class-validator';

/** Правка позиции каталога (панель строки). materialId: null — снять связь. */
export class CatalogItemPatchDto {
  @ApiPropertyOptional({ description: 'Артикул предложения поставщика', maxLength: 100 })
  @IsOptional() @IsString() @MaxLength(100) article?: string;
  @ApiPropertyOptional({ description: 'Дата цены, ГГГГ-ММ-ДД' })
  @IsOptional() @IsString() @MaxLength(30) priceDate?: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Ссылка HTTP(S); null или пустая строка очищает', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000) productUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(300) name?: string;
  @IsOptional() @IsString() @MaxLength(40) unit?: string;
  @IsOptional() @IsString() @MaxLength(100) color?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(100) optGroup?: string;
  @IsOptional() @IsNumber() @Min(0) price?: number;
  @IsOptional() @IsBoolean() inStock?: boolean;
  @IsOptional() @IsMongoId() materialId?: string | null;
}

/** Создание позиции вручную (POST) и строка массовой записи (скрипты). */
export class CatalogItemDto {
  @ApiPropertyOptional({ type: String, nullable: true, description: 'Ссылка на товар у этого поставщика, HTTP(S)', maxLength: 1000 })
  @IsOptional() @IsString() @MaxLength(1000) productUrl?: string | null;
  @IsMongoId() supplierId!: string;
  @IsOptional() @IsString() @MaxLength(100) article?: string;
  @IsString() @MaxLength(300) name!: string;
  @IsOptional() @IsString() @MaxLength(100) color?: string;
  @IsOptional() @IsString() @MaxLength(40) unit?: string;
  @IsOptional() @IsNumber() @Min(0) price?: number;
  @IsOptional() @IsString() priceDate?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsMongoId() materialId?: string;
  @IsOptional() @IsIn(['request', 'stock', 'manual']) source?: 'request' | 'stock' | 'manual';
}

export class CatalogBulkDto {
  @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => CatalogItemDto)
  items!: CatalogItemDto[];
}
