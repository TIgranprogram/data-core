import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsMongoId, IsOptional, Min, ValidateIf, ValidateNested } from 'class-validator';

export class ConfirmMatchDto {
  @ApiPropertyOptional({ description: 'Версия позиции при выборе (0, если версии ещё нет)', minimum: 0 })
  @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(0) expectedVersion?: number;
  @ApiProperty({ description: 'Позиция договора (incomes)' }) @IsMongoId() lineId!: string;
  @ApiProperty({ description: 'Изделие (products)' }) @IsMongoId() productId!: string;
}

export class NoneMatchDto {
  @ApiProperty({ description: 'Позиция договора, которая не является изделием' }) @IsMongoId() lineId!: string;
}

export class UnlinkMatchDto {
  @ApiProperty({ description: 'Позиция договора для повторного сопоставления' }) @IsMongoId() lineId!: string;
  @ApiPropertyOptional({ description: 'Изделие в открытой карточке позиции' }) @ValidateIf((_, value) => value !== undefined) @IsMongoId() expectedProductId?: string;
}

export class BulkMatchItemDto {
  @ApiProperty() @IsMongoId() lineId!: string;
  @ApiPropertyOptional({ description: 'Изделие; null — «не изделие»', nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsMongoId() productId?: string | null;
}

export class BulkMatchDto {
  @ApiProperty({ type: [BulkMatchItemDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => BulkMatchItemDto) items!: BulkMatchItemDto[];
}
