import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayNotEmpty, IsArray, IsBoolean, IsMongoId, ValidateIf } from 'class-validator';

export class OrderInWorkDto {
  @ApiPropertyOptional({ type: String })
  @ValidateIf((_body, id) => id !== undefined)
  @IsMongoId()
  invoiceId?: string;

  @ApiPropertyOptional({ type: [String], minItems: 1 })
  @ValidateIf((_body, ids) => ids !== undefined)
  @IsArray()
  @ArrayNotEmpty()
  @IsMongoId({ each: true })
  requestIds?: string[];

  @ApiProperty({ type: Boolean })
  @IsBoolean()
  orderInWork!: boolean;
}

export class OrderInWorkResultDto {
  @ApiProperty({ type: Boolean })
  orderInWork!: boolean;
}
