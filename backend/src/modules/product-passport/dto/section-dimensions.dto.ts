import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsMongoId, IsNumber, IsPositive } from 'class-validator';

export class SectionSizeDto {
  @ApiProperty({ type: Number, minimum: 0, exclusiveMinimum: true, description: 'Длина сечения Д, мм.' })
  @IsNumber() @IsPositive() length!: number;
  @ApiProperty({ type: Number, minimum: 0, exclusiveMinimum: true, description: 'Ширина сечения Ш, мм.' })
  @IsNumber() @IsPositive() width!: number;
}

export class SectionDimensionsDto extends SectionSizeDto {
  @ApiProperty({ type: String, description: 'ID фактически показанной схемы установки.' })
  @IsMongoId() photoId!: string;
}

export class SectionDimensionsTargetDto {
  @ApiProperty({ type: String })
  @IsMongoId() photoId!: string;
  @ApiProperty({ enum: ['foundation', 'mounting'] })
  @IsIn(['foundation', 'mounting']) kind!: 'foundation' | 'mounting';
  @ApiProperty({ type: String })
  @IsMongoId() installationTypeId!: string;
}
