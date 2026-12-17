import { ApiExtraModels, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import { CatalogChoiceDto, CatalogFacetsResponseDto } from '../../common/catalog/catalog-facets-response.dto';

const noObject = { type: 'object', nullable: true, enum: [null] };

/** Оси материала в миллиметрах, заполнены только известные размеры. */
class StockDimensionsDto {
  @ApiPropertyOptional() length?: number;
  @ApiPropertyOptional() width?: number;
  @ApiPropertyOptional() height?: number;
  @ApiPropertyOptional() depth?: number;
  @ApiPropertyOptional() thickness?: number;
  @ApiPropertyOptional() diameter?: number;
}

class StockSectionProfileDto {
  @ApiProperty({ enum: ['rect', 'round', 'unknown'] }) shape!: string;
  @ApiPropertyOptional() widthMm?: number;
  @ApiPropertyOptional() heightMm?: number;
  @ApiPropertyOptional() diameterMm?: number;
  @ApiPropertyOptional() wallMm?: number;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['complete', 'incomplete', 'conflict', 'unknown'] }) state!: string;
  @ApiProperty({ enum: ['dimensions', 'assortment', 'mixed'] }) source!: string;
}

class StockPhotoLinksDto {
  @ApiProperty() url!: string;
  @ApiProperty() thumb!: string;
}

class StockItemPhotoDto extends StockPhotoLinksDto {
  @ApiProperty() id!: string;
}

class StockOffcutSummaryDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() qty!: number;
  @ApiProperty({ type: Number, nullable: true }) length!: number | null;
}

class StockSearchRowDto {
  @ApiProperty() id!: string;
  @ApiProperty() materialId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) categoryName!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty() free!: number;
}

class StockWheelSpecsDto {
  @ApiPropertyOptional() wheelKind?: string;
  @ApiPropertyOptional() outerDiameter?: string;
  @ApiPropertyOptional() wheelThickness?: string;
  @ApiPropertyOptional() bore?: string;
  @ApiPropertyOptional() grit?: string;
}

class StockCatalogFacetsDto extends CatalogFacetsResponseDto {
  @ApiPropertyOptional({ type: [CatalogChoiceDto] }) wheelKind?: CatalogChoiceDto[];
  @ApiPropertyOptional({ type: [CatalogChoiceDto] }) outerDiameter?: CatalogChoiceDto[];
  @ApiPropertyOptional({ type: [CatalogChoiceDto] }) wheelThickness?: CatalogChoiceDto[];
  @ApiPropertyOptional({ type: [CatalogChoiceDto] }) bore?: CatalogChoiceDto[];
  @ApiPropertyOptional({ type: [CatalogChoiceDto] }) grit?: CatalogChoiceDto[];
}

export class StockItemsRowDto extends StockSearchRowDto {
  @ApiPropertyOptional({ type: StockWheelSpecsDto, description: 'Маркировка абразивного круга или диска из названия. Только распознанные признаки, размеры в мм.' })
  wheelSpecs?: StockWheelSpecsDto;
  @ApiPropertyOptional({ type: String, nullable: true }) article?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) sku?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) unit?: string | null;
  @ApiProperty({ type: String, nullable: true }) materialKind!: string | null;
  @ApiProperty({ type: String, nullable: true }) pdmCode!: string | null;
  @ApiProperty({ type: [String] }) pdmAliases!: string[];
  @ApiProperty({ type: String, nullable: true }) standardRef!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierArticle!: string | null;
  @ApiProperty({ type: String, nullable: true }) internalCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) articleSource!: string | null;
  @ApiProperty({ type: String, nullable: true }) categoryId!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) notes?: string | null;
  @ApiProperty({ type: String, nullable: true }) fullName!: string | null;
  @ApiProperty({ type: String, nullable: true }) invoiceName!: string | null;
  @ApiProperty() reservedQty!: number;
  @ApiProperty() minQuantity!: number;
  @ApiProperty() ordered!: number;
  @ApiProperty({ type: String, nullable: true }) assortment!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialGrade!: string | null;
  @ApiProperty({ type: String, nullable: true }) typeName!: string | null;
  @ApiProperty({ type: Boolean, nullable: true }) washed!: boolean | null;
  @ApiProperty({ type: StockDimensionsDto }) dims!: StockDimensionsDto;
  @ApiProperty({ type: String, enum: ['pipe', 'sheet', null], nullable: true }) metal!: string | null;
  @ApiPropertyOptional({ type: StockSectionProfileDto }) sectionProfile?: StockSectionProfileDto;
  @ApiProperty({ type: String, nullable: true }) offcutOf!: string | null;
  @ApiProperty({ type: [StockOffcutSummaryDto] }) offcuts!: StockOffcutSummaryDto[];
  @ApiPropertyOptional({ type: Number, nullable: true }) weightKg?: number | null;
  @ApiProperty({ type: Number, nullable: true }) weightG!: number | null;
  @ApiProperty({ type: String, nullable: true }) zoneName!: string | null;
  @ApiProperty({ type: String, nullable: true }) storageItemId!: string | null;
  @ApiProperty({ enum: ['single', 'multiple'] }) countMode!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastCountedAt!: string | null;
  @ApiProperty({ enum: ['ok', 'low', 'none'] }) status!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time' }) updatedAt?: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) deletedAt!: string | null;
  @ApiProperty() hangingQty!: number;
  @ApiProperty({ type: [StockItemPhotoDto] }) photos!: StockItemPhotoDto[];
}

class StockItemsCountsDto {
  @ApiProperty({ type: 'integer' }) all!: number;
  @ApiProperty({ type: 'integer' }) ok!: number;
  @ApiProperty({ type: 'integer' }) low!: number;
  @ApiProperty({ type: 'integer' }) none!: number;
  @ApiProperty({ type: 'integer' }) reserved!: number;
  @ApiProperty({ type: 'integer' }) ordered!: number;
}

export class StockItemsPageDto {
  @ApiProperty({ type: [StockItemsRowDto] }) items!: StockItemsRowDto[];
  @ApiProperty({ type: 'integer' }) total!: number;
  @ApiProperty({ type: 'integer' }) page!: number;
  @ApiProperty({ type: 'integer' }) limit!: number;
  @ApiProperty({ type: StockItemsCountsDto }) counts!: StockItemsCountsDto;
  @ApiProperty() warehouseId!: string;
  @ApiProperty() warehouseName!: string;
  @ApiPropertyOptional({ type: StockCatalogFacetsDto, description: 'При catalogFacets=1. Дополнительные признаки при выборе типа «Круг», «Диск» или фильтра маркировки.' })
  catalogFacets?: StockCatalogFacetsDto;
}

class StockOpenPurchaseDto {
  @ApiProperty({ enum: ['requested', 'in_progress', 'ordered'] }) status!: string;
  @ApiProperty() paid!: boolean;
  @ApiProperty() qty!: number;
  @ApiProperty() unit!: string;
}

class StockLastPurchaseDto {
  @ApiProperty({ type: String, format: 'date-time' }) date!: string;
  @ApiProperty({ enum: ['order', 'invoice'] }) dateKind!: string;
  @ApiProperty({ type: 'integer', nullable: true }) num!: number | null;
}

/** После базовой проекции идут поля, добавляемые только в разрешённой витрине. */
@ApiExtraModels(StockLastPurchaseDto, StockPhotoLinksDto)
class StockLookupRowDto extends StockSearchRowDto {
  @ApiProperty({ type: String, nullable: true }) article!: string | null;
  @ApiProperty({ type: String, nullable: true }) unit!: string | null;
  @ApiPropertyOptional() reservedQty?: number;
  @ApiPropertyOptional({ type: [StockOpenPurchaseDto] }) openPurchases?: StockOpenPurchaseDto[];
  @ApiPropertyOptional({ anyOf: [{ $ref: getSchemaPath(StockLastPurchaseDto) }, noObject] })
  lastPurchase?: StockLastPurchaseDto | null;
  @ApiPropertyOptional({ type: String, nullable: true }) typeName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) assortment?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) materialGrade?: string | null;
  @ApiPropertyOptional({ type: StockDimensionsDto }) dims?: StockDimensionsDto;
  @ApiPropertyOptional({ type: String, enum: ['pipe', 'sheet', null], nullable: true }) metal?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) fullName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) invoiceName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) standardRef?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) supplierId?: string | null;
  @ApiPropertyOptional() supplierName?: string;
  @ApiPropertyOptional({ anyOf: [{ $ref: getSchemaPath(StockPhotoLinksDto) }, noObject] })
  photo?: StockPhotoLinksDto | null;
  @ApiPropertyOptional({ type: [StockPhotoLinksDto] }) photos?: StockPhotoLinksDto[];
  @ApiPropertyOptional() color?: string;
  @ApiPropertyOptional({ type: Boolean, nullable: true }) washed?: boolean | null;
}

export class StockLookupResultDto {
  @ApiProperty({ type: [StockLookupRowDto] }) items!: StockLookupRowDto[];
}
