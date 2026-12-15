import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsMongoId, IsNumber, IsObject, IsPositive, Matches, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { DIRECT_COST_CENTERS, type DirectCostCenter } from './cost-center';
import { SupplyImportItemDto } from './dto-supply-imports';

const optional = () => ValidateIf((_dto, value) => value !== undefined);
const text = /^(?!.*(?:https?:|www\.|:\/\/|[\u0000-\u001f]))(?=.*\S).+$/iu;
const actions = ['payment', 'stock', 'direct', 'cancel'] as const;

export class ImportActionLineDto {
  @ApiProperty() @IsMongoId() id!: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 3 }) @IsPositive() quantity!: number;
}

export class ImportActionItemDto extends SupplyImportItemDto {
  @ApiPropertyOptional() @optional() @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() amount?: number;
  @ApiPropertyOptional({ type: [ImportActionLineDto] }) @optional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200)
  @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => ImportActionLineDto) lines?: ImportActionLineDto[];
}

export class ImportActionPreviewDto {
  @ApiProperty({ enum: actions }) @IsIn(actions) action!: typeof actions[number];
  @ApiProperty({ type: [ImportActionItemDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000)
  @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => ImportActionItemDto) items!: ImportActionItemDto[];
  @ApiPropertyOptional() @optional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() warehouseId?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() companyId?: string;
  @ApiPropertyOptional() @optional() @IsMongoId() directOrderId?: string;
  @ApiPropertyOptional({ enum: DIRECT_COST_CENTERS }) @optional() @IsIn(DIRECT_COST_CENTERS) directCostCenter?: DirectCostCenter;
  @ApiPropertyOptional() @optional() @Matches(text) @MaxLength(200) destination?: string;
  @ApiPropertyOptional() @optional() @Matches(text) @MaxLength(1000) basis?: string;
  @ApiPropertyOptional() @optional() @Matches(text) @MaxLength(1000) reason?: string;
}

export class ImportActionConfirmDto {
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) token!: string;
}
