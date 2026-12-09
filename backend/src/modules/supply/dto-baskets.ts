import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsMongoId, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const MAX_QTY = 1_000_000_000;

class BasketPipeDto {
  @ApiPropertyOptional({ enum: ['pieces', 'metres'], nullable: true }) @IsOptional() @IsIn(['pieces', 'metres']) unitMode?: 'pieces' | 'metres' | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0.000001) @Max(MAX_QTY) lengthM?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 100) material?: string | null;
}

export class BasketRowDto {
  @ApiProperty() @IsMongoId() materialId!: string;
  @ApiProperty() @IsNumber() @Min(0.000001) @Max(MAX_QTY) qty!: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 500) name?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 100) article?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 50) unit?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) category?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) type?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 100) grade?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsMongoId() supplierId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Length(0, 200) supplierName?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber() @Min(0.000001) @Max(MAX_QTY) orderLengthM?: number | null;
  @ApiPropertyOptional({ type: BasketPipeDto, nullable: true }) @IsOptional() @IsObject() @ValidateNested() @Type(() => BasketPipeDto) pipe?: BasketPipeDto | null;
}

class BasketRowsDto {
  @ApiProperty({ type: [BasketRowDto], maxItems: 200 })
  @IsArray() @IsObject({ each: true }) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BasketRowDto) rows!: BasketRowDto[];
}

export class CreateBasketDto extends BasketRowsDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() clientUid?: string;
}

export class UpdateBasketDto extends BasketRowsDto {
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
}

class BasketSubmitLineDto {
  @ApiProperty() @IsMongoId() materialId!: string;
  @ApiProperty() @IsNumber() @Min(0.000001) @Max(MAX_QTY) qty!: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsMongoId() supplierId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 2000) note?: string;
}

export class SubmitBasketDto {
  @ApiProperty() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
  @ApiProperty({ type: [BasketSubmitLineDto], minItems: 1, maxItems: 200 })
  @IsArray() @IsObject({ each: true }) @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BasketSubmitLineDto) items!: BasketSubmitLineDto[];
}
