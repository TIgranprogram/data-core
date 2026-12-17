import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { STOCK_CATALOG_AXES } from './catalog-selection';

export class CatalogChoiceDto {
  @ApiProperty() id!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ type: 'integer' }) count!: number;
  @ApiPropertyOptional({ enum: STOCK_CATALOG_AXES, isArray: true, description: 'Признаки, сохраняемые при смене семейства' })
  keep?: string[];
}

export class CatalogFacetsResponseDto {
  @ApiProperty({ type: [CatalogChoiceDto] }) family!: CatalogChoiceDto[];
  @ApiProperty({ type: [CatalogChoiceDto] }) type!: CatalogChoiceDto[];
  @ApiProperty({ type: [CatalogChoiceDto] }) thread!: CatalogChoiceDto[];
  @ApiProperty({ type: [CatalogChoiceDto] }) length!: CatalogChoiceDto[];
  @ApiProperty({ type: [CatalogChoiceDto] }) pitch!: CatalogChoiceDto[];
  @ApiProperty({ type: [CatalogChoiceDto] }) standard!: CatalogChoiceDto[];
}
