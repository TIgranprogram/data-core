import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsDateString, ValidateIf } from 'class-validator';
import { CreateProductPassportDto } from './create-product-passport.dto';

export class UpdateProductPassportDto extends PartialType(CreateProductPassportDto) {
  /** Версия экземпляра, открытая в редакторе. */
  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'updatedAt открытого экземпляра; устаревшая версия получает 409.' })
  @ValidateIf((_, value) => value !== undefined) @IsDateString({ strict: true }) expectedUpdatedAt?: string;
}
