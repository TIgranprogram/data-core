import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsMongoId, IsOptional } from 'class-validator';
import { PassportPresentationDto } from './presentation.dto';

/** Предпросмотр PDF паспорта по изделию без выпуска. */
export class PassportPreviewDto extends PassportPresentationDto {
  @ApiProperty({ description: 'id изделия' }) @IsMongoId({ message: 'productId: неверный id изделия' }) productId!: string;
  @ApiPropertyOptional({ enum: ['pages', 'print'] }) @IsOptional() @IsIn(['pages', 'print']) mode?: 'pages' | 'print';
  @ApiPropertyOptional({ description: 'чёрно-белый' }) @IsOptional() @IsBoolean() bw?: boolean;
  @ApiPropertyOptional({ description: 'Наша фирма для чёрно-белого полного образца без выпуска' })
  @IsOptional() @IsMongoId() reviewOrgId?: string;
  /** Не путать с variant: passport — только паспорт (умолч.), tech — техописание из состава, combined — паспорт, затем техописание. */
  @ApiPropertyOptional({ enum: ['passport', 'tech', 'combined'], description: 'passport — только паспорт (умолч.); tech — техническое описание из состава; combined — паспорт, затем техописание одним PDF' })
  @IsOptional() @IsIn(['passport', 'tech', 'combined']) pack?: 'passport' | 'tech' | 'combined';
}
