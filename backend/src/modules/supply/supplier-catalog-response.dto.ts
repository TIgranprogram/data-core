import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CatalogFacetsResponseDto } from '../../common/catalog/catalog-facets-response.dto';

class SupplierCatalogPhotoDto {
  @ApiProperty() id!: string;
  @ApiProperty() url!: string;
  @ApiProperty() thumb!: string;
}

class SupplierCatalogPriceDto {
  @ApiPropertyOptional() price?: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) date!: string | null;
  @ApiPropertyOptional() source?: string;
}

export class SupplierCatalogRowDto {
  @ApiProperty({ description: 'ID предложения или m:<materialId> для материала без предложения.' }) id!: string;
  @ApiPropertyOptional({ enum: ['offer', 'material'], description: 'Возвращается при объединённой выдаче view=all.' })
  kind?: string;
  @ApiProperty({ type: String, nullable: true }) supplierId!: string | null;
  @ApiProperty() supplierName!: string;
  @ApiProperty() supplierInn!: string;
  @ApiProperty() article!: string;
  @ApiProperty() name!: string;
  @ApiProperty() color!: string;
  @ApiProperty() unit!: string;
  @ApiPropertyOptional({ type: Number, nullable: true }) priceHint?: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) priceDate!: string | null;
  @ApiProperty() optGroup!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ type: String, nullable: true }) productUrl!: string | null;
  @ApiProperty() source!: string;
  @ApiProperty({ type: String, nullable: true }) materialId!: string | null;
  @ApiProperty() materialName!: string;
  @ApiProperty() materialArticle!: string;
  @ApiPropertyOptional({ description: 'Размер из сортамента доступного материала. Только для внутренней сессии с доступом к складу. При отсутствии размера или доступа поле опущено.' })
  materialSize?: string;
  @ApiProperty({ type: Number, nullable: true }) stockQty!: number | null;
  @ApiProperty({ type: String, nullable: true }) categoryId!: string | null;
  @ApiProperty({ type: Boolean, nullable: true }) inStock!: boolean | null;
  @ApiProperty() photoUrl!: string;
  @ApiProperty({ type: [SupplierCatalogPhotoDto] }) photos!: SupplierCatalogPhotoDto[];
  @ApiProperty() thumb!: string;
  @ApiProperty({ type: [SupplierCatalogPriceDto] }) priceHistory!: SupplierCatalogPriceDto[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt!: string | null;
}

export class SupplierCatalogPageDto {
  @ApiProperty({ type: [SupplierCatalogRowDto] }) items!: SupplierCatalogRowDto[];
  @ApiProperty({ type: 'integer' }) total!: number;
  @ApiProperty({ type: 'integer' }) page!: number;
  @ApiProperty({ type: 'integer' }) limit!: number;
  @ApiPropertyOptional({ type: CatalogFacetsResponseDto, description: 'Счётчики доступных позиций при catalogFacets=1.' })
  catalogFacets?: CatalogFacetsResponseDto;
}
