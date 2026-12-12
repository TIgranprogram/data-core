import { ApiExtraModels, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';

class SupplyRequestPhotoLinksDto {
  @ApiProperty() url!: string;
  @ApiProperty() thumb!: string;
}

class SupplyRequestOwnPhotoDto extends SupplyRequestPhotoLinksDto {
  @ApiProperty() id!: string;
}

/** Вид обновлённой заявки. Старые поля могут отсутствовать, денежные зависят от прав. */
@ApiExtraModels(SupplyRequestPhotoLinksDto)
export class SupplyRequestPatchResultDto {
  @ApiProperty() id!: string;
  @ApiProperty() _id!: string;
  @ApiPropertyOptional({ oneOf: [{ type: 'integer' }, { type: 'string' }] })
  num?: number | string;
  @ApiPropertyOptional({ type: String, nullable: true }) title?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) unit?: string | null;
  @ApiPropertyOptional({
    oneOf: [{ type: 'number', nullable: true }, { type: 'string', enum: [''] }],
    description: 'Количество заявки. Историческая запись без количества может содержать null, пустую строку или не иметь поля.',
  })
  qty?: number | null | '';
  @ApiPropertyOptional({ type: 'integer', minimum: 0 }) version?: number;
  @ApiPropertyOptional({ enum: ['in_progress', 'requested', 'ordered', 'received', 'cancelled'] })
  status?: string;
  @ApiProperty() statusLabel!: string;
  @ApiPropertyOptional({ enum: ['urgent', 'normal', 'low'] }) priority?: string;
  @ApiProperty() priorityLabel!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) materialId?: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) categoryId?: string | null;
  @ApiProperty({ type: String, nullable: true }) categoryName!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) supplierId?: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) companyId?: string | null;
  @ApiProperty({ type: String, nullable: true }) companyName!: string | null;
  @ApiProperty({ type: String, nullable: true }) articleId!: string | null;
  @ApiProperty({ type: String, nullable: true }) articleName!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) article?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) color?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) invoiceId?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) priceHint?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) invoiceAmount?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true }) invoiceNote?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) notes?: string | null;
  @ApiProperty({ type: [SupplyRequestOwnPhotoDto] }) photos!: SupplyRequestOwnPhotoDto[];
  @ApiProperty({ anyOf: [{ $ref: getSchemaPath(SupplyRequestPhotoLinksDto) }, { type: 'object', nullable: true, enum: [null] }] })
  photo!: SupplyRequestPhotoLinksDto | null;
  @ApiProperty({ anyOf: [{ $ref: getSchemaPath(SupplyRequestPhotoLinksDto) }, { type: 'object', nullable: true, enum: [null] }] })
  materialPhoto!: SupplyRequestPhotoLinksDto | null;
}
