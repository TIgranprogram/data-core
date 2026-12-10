import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsMongoId, IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';

export const MAX_TEMPLATE_QTY = 1_000_000;

export class SaveBasketTemplateDto {
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
  @ApiProperty() @IsNumber() @Min(0.000001) @Max(MAX_TEMPLATE_QTY) baseQty!: number;
}

export class OrderBasketTemplateDto {
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) templateRevision!: number;
  @ApiProperty() @IsNumber() @Min(0.000001) @Max(MAX_TEMPLATE_QTY) qty!: number;
  @ApiProperty({ format: 'uuid' }) @IsUUID() operationId!: string;
  @ApiProperty({ enum: ['all', 'shortage'] }) @IsIn(['all', 'shortage']) mode!: 'all' | 'shortage';
  @ApiPropertyOptional() @IsOptional() @IsMongoId() salesOrderLineId?: string;
}

export class BasketTemplateOrderResultDto {
  @ApiProperty({ format: 'uuid' }) operationId!: string;
  @ApiProperty() basketId!: string;
  @ApiProperty({ type: [String] }) requestIds!: string[];
  @ApiProperty({ type: [String] }) invoiceIds!: string[];
}
