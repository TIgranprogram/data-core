import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Equals, IsIn, IsMongoId, IsObject, IsOptional, ValidateIf } from 'class-validator';
import { MODULES_MAX } from '../../../common/passport/modules';
import { PASSPORT_VARIANTS, type PassportVariant } from '../passport-variants';

export class PassportTemplateQueryDto {
  @ApiPropertyOptional({ enum: PASSPORT_VARIANTS, default: 'short' })
  @ValidateIf((_, v) => v !== undefined)
  @IsIn(PASSPORT_VARIANTS)
  variant?: PassportVariant;
}

export class PassportPresentationDto extends PassportTemplateQueryDto {
  @ApiPropertyOptional({ enum: [1] })
  @ValidateIf((_, v) => v !== undefined)
  @Equals(1)
  presentationVersion?: 1;
}

export class PassportOrderQueryDto extends PassportPresentationDto {
  @Type(() => Number)
  declare presentationVersion?: 1;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  supplierOrgId?: string;
}

const EXERCISE_SCHEMA = { type: 'object' as const, nullable: true, additionalProperties: false, required: ['initialPosition', 'movement', 'muscles'], properties: { initialPosition: { type: 'string' as const }, movement: { type: 'string' as const }, muscles: { type: 'string' as const } }, description: 'Необязательный блок упражнения: три непустые plain-text части, суммарно ≤4000 после CRLF→LF и trim; null удаляет только блок.' };
const MODULES_SCHEMA = {
  type: 'array' as const, maxItems: MODULES_MAX,
  items: {
    type: 'object' as const, required: ['name', 'qty'],
    properties: {
      name: { type: 'string' as const, minLength: 1, maxLength: 120 },
      qty: { type: 'integer' as const, minimum: 1, maximum: 10000 },
      dims: { type: 'string' as const, maxLength: 60 },
      photoId: { type: 'string' as const, pattern: '^[0-9a-fA-F]{24}$' },
    },
  },
};
const SECTION_DIMENSIONS_SCHEMA = {
  type: 'object' as const, nullable: true, additionalProperties: false, required: ['length', 'width', 'photoId'],
  properties: {
    length: { type: 'number' as const, minimum: 0, exclusiveMinimum: true },
    width: { type: 'number' as const, minimum: 0, exclusiveMinimum: true },
    photoId: { type: 'string' as const, pattern: '^[0-9a-fA-F]{24}$' },
  },
};
const SECTION_TARGET_SCHEMA = {
  type: 'object' as const, nullable: true, additionalProperties: false, required: ['photoId', 'kind', 'installationTypeId'],
  properties: {
    photoId: SECTION_DIMENSIONS_SCHEMA.properties.photoId,
    kind: { type: 'string' as const, enum: ['foundation', 'mounting'] },
    installationTypeId: SECTION_DIMENSIONS_SCHEMA.properties.photoId,
  },
};

export class PatchPassportTemplateDto {
  @ApiProperty({
    type: 'object', additionalProperties: true, properties: { exerciseInstructions: EXERCISE_SCHEMA, modules: MODULES_SCHEMA, sectionDimensions: SECTION_DIMENSIONS_SCHEMA },
    description: 'Собственные поля для записи. simpleDescription: {mode:"parts",partIds:[...]} для сборки из частей, {text,partIds} или {mode:"manual",text,partIds} для своего текста, null для сброса. modules заменяет список в переданном порядке; [] очищает список. sectionDimensions задаёт отдельные размеры А–А в мм для точного фото, null снимает подпись.',
    example: { simpleDescription: { mode: 'parts', partIds: ['6537c21dd0f2c297559c4394'] } },
  })
  @IsObject()
  changes!: Record<string, unknown>;

  @ApiProperty({
    type: 'object', additionalProperties: true, properties: { exerciseInstructions: EXERCISE_SCHEMA, modules: { ...MODULES_SCHEMA, nullable: true }, sectionDimensions: SECTION_DIMENSIONS_SCHEMA, sectionDimensionsTarget: SECTION_TARGET_SCHEMA },
    description: 'Прежние собственные значения с теми же ключами. exerciseInstructions, simpleDescription, modules и sectionDimensions передаются целиком из defaults или как null при отсутствии. При изменении sectionDimensions дополнительно передаётся sectionDimensionsTarget из document, включая null при отсутствии схемы. При конфликте чтения и сохранения возвращается 409.',
    example: { simpleDescription: null },
  })
  @IsObject()
  expected!: Record<string, unknown>;
}
