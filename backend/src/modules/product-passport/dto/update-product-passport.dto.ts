import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsObject, ValidateIf, ValidateNested } from 'class-validator';
import { CreateProductPassportDto } from './create-product-passport.dto';
import { SectionDimensionsDto, SectionDimensionsTargetDto } from './section-dimensions.dto';

export class UpdateProductPassportDto extends PartialType(CreateProductPassportDto) {
  /** Версия экземпляра, открытая в редакторе. */
  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'updatedAt открытого экземпляра; устаревшая версия получает 409.' })
  @ValidateIf((_, value) => value !== undefined) @IsDateString({ strict: true }) expectedUpdatedAt?: string;
  @ApiPropertyOptional({ type: SectionDimensionsDto, nullable: true, description: 'Размеры показанной схемы А–А; null снимает подпись. Требуется expectedUpdatedAt.' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsObject() @ValidateNested() @Type(() => SectionDimensionsDto) sectionDimensions?: SectionDimensionsDto | null;
  @ApiPropertyOptional({ type: SectionDimensionsTargetDto, nullable: true, description: 'Цель редактора до изменения размеров. Обязательна при sectionDimensions; null — показанная схема отсутствовала.' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsObject() @ValidateNested() @Type(() => SectionDimensionsTargetDto) expectedSectionDimensionsTarget?: SectionDimensionsTargetDto | null;
}
