import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsMongoId, IsNumber,
  IsString, Length, Matches, Min, ValidateIf, ValidateNested,
} from 'class-validator';

import { DimensionDto } from '../material/dto/create-material.dto';

const intakeUidPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const taxModes = ['included', 'excluded', 'none'] as const;
export type SupplyIntakeVatMode = (typeof taxModes)[number];

export class SupplyInvoiceIntakeParamDto {
  @ApiProperty({ pattern: intakeUidPattern.source })
  @Matches(intakeUidPattern, { message: 'Некорректный ключ загрузки счёта' })
  uid!: string;
}

export class SupplyInvoiceIntakeLineDto {
  @ApiProperty() @IsString() @Length(1, 100) rowKey!: string;
  @ApiProperty() @IsString() @Length(1, 500) title!: string;
  @ApiProperty() @IsNumber() @Min(0) qty!: number;
  @ApiProperty() @IsString() @Length(1, 50) unit!: string;
  @ApiProperty() @IsNumber() @Min(0) unitPrice!: number;
  @ApiProperty() @IsNumber() @Min(0) amount!: number;
}

const goodsKinds = ['raw', 'purchased', 'fastener'] as const;
const present = (_dto: unknown, value: unknown) => value !== undefined;

export class IntakeMaterialPlanRowDto {
  @ApiProperty() @IsString() @Length(1, 100) rowKey!: string;
  @ApiProperty({ type: Boolean, allOf: [{ type: 'boolean', enum: [true] }] }) @IsIn([true]) verified!: true;
  @ApiProperty() @IsString() @Length(1, 64) article!: string;
  @ApiPropertyOptional() @ValidateIf(present) @IsString() @Length(1, 64) color?: string;
  @ApiPropertyOptional() @ValidateIf(present) @IsString() @Length(1, 64) internalArticle?: string;
  @ApiPropertyOptional({ type: [DimensionDto] })
  @ValidateIf(present) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(6) @ValidateNested({ each: true })
  @Type(() => DimensionDto)
  dimensions?: DimensionDto[];
  @ApiPropertyOptional() @ValidateIf(present) @IsMongoId() materialId?: string;
  @ApiPropertyOptional({ type: Boolean, allOf: [{ type: 'boolean', enum: [true] }] }) @ValidateIf(present) @IsIn([true]) createIfMissing?: true;
  @ApiPropertyOptional() @ValidateIf(present) @IsMongoId() categoryId?: string;
  @ApiPropertyOptional({ enum: goodsKinds }) @ValidateIf(present) @IsIn(goodsKinds) materialKind?: (typeof goodsKinds)[number];
  @ApiPropertyOptional() @ValidateIf(present) @IsString() @Length(1, 256) materialGrade?: string;
  @ApiPropertyOptional() @ValidateIf(present) @IsString() @Length(1, 256) standardRef?: string;
  @ApiPropertyOptional() @ValidateIf(present) @IsString() @Length(1, 256) assortment?: string;
}

export class SupplyInvoiceIntakeDto extends SupplyInvoiceIntakeParamDto {
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' }) @Matches(/^[a-f0-9]{64}$/) sourceSha256!: string;
  @ApiProperty() @IsMongoId() fileId!: string;
  @ApiProperty() @IsMongoId() supplierId!: string;
  @ApiProperty() @IsMongoId() payerCompanyId!: string;
  @ApiProperty() @IsString() @Length(1, 200) no!: string;
  @ApiProperty({ format: 'date' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @ApiProperty({ enum: ['RUB'] }) @IsIn(['RUB']) currency!: 'RUB';
  @ApiProperty() @IsNumber() @Min(0) gross!: number;
  @ApiProperty({ enum: taxModes }) @IsIn(taxModes) vatMode!: SupplyIntakeVatMode;
  @ApiPropertyOptional() @ValidateIf((_dto, value) => value !== undefined) @IsIn([0, 5, 7, 10, 20, 22]) vatRate?: number;
  @ApiPropertyOptional() @ValidateIf((_dto, value) => value !== undefined) @IsNumber() @Min(0) vatAmount?: number;

  @ApiProperty({ type: [SupplyInvoiceIntakeLineDto], minItems: 1, maxItems: 500 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true })
  @Type(() => SupplyInvoiceIntakeLineDto)
  lines!: SupplyInvoiceIntakeLineDto[];

  @ApiPropertyOptional({ type: [IntakeMaterialPlanRowDto], minItems: 1, maxItems: 500 })
  @ValidateIf(present) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true })
  @Type(() => IntakeMaterialPlanRowDto)
  materialPlan?: IntakeMaterialPlanRowDto[];
}

export class SupplyInvoiceIntakeReceiptDto {
  @ApiProperty() uid!: string;
  @ApiProperty() sourceSha256!: string;
  @ApiProperty() invoiceId!: string;
  @ApiProperty({ type: [String] }) requestIds!: string[];
  @ApiProperty() payloadHash!: string;
}
