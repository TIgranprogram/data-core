import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsString, IsUUID, Matches, Max, Min, ValidateIf } from 'class-validator';

export const SOURCES = ['web', 'pult', 'handler', 'model'] as const;
export const STAGES = ['ui', 'intake', 'extract', 'classify', 'match', 'validate', 'publish', 'model'] as const;
export const REASONS = {
  WEB_ACTION_FAILED: 'Не удалось выполнить действие на сайте.',
  INTAKE: 'Не удалось завершить разбор поступления.',
  ORIGINAL: 'Оригинал изменился во время обработки.',
  SOURCE_FORMAT: 'Формат или структура оригинала требуют сверки.',
  EXTRACTOR: 'Не удалось извлечь данные из оригинала.',
  MODEL_UNAVAILABLE: 'Локальная модель недоступна.',
  QUESTION: 'Для продолжения нужен ответ оператора.',
  REVIEW_REQUIRED: 'Документ требует ручной проверки.',
  API_UNAVAILABLE: 'Сервис Data Core недоступен.',
  VERSION: 'Версия записи изменилась.',
  ACTOR: 'Для этой операции требуется исходная учётная запись.',
  CONTOUR: 'Операция относится к другому контуру.',
  JOURNAL: 'Не удалось подтвердить запись в журнале.',
};
export const DECISIONS = ['source_corrected', 'model_restored', 'settings_corrected', 'reviewed'] as const;
export const EXPECTED = ['retry_original', 'verify_result', 'no_retry'] as const;
const version = /^(?:[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}|[a-f0-9]{7,40}|\d{4}-\d{2}-\d{2})$/;
const whenPresent = () => ValidateIf((_o, value) => value !== undefined);

export class ExceptionContextDto {
  @ApiProperty({ enum: SOURCES }) @IsIn(SOURCES)
  source!: typeof SOURCES[number];
  @ApiProperty({ enum: STAGES }) @IsIn(STAGES)
  stage!: typeof STAGES[number];
  @ApiProperty({ enum: Object.keys(REASONS) }) @IsIn(Object.keys(REASONS))
  code!: keyof typeof REASONS;
  @ApiProperty({ minimum: 1, maximum: 10000 }) @IsInt() @Min(1) @Max(10000)
  attempts!: number;
  @ApiPropertyOptional({ format: 'uuid' }) @whenPresent() @IsUUID()
  operationId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @whenPresent() @IsUUID()
  batchId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @whenPresent() @IsUUID()
  arrivalId?: string;
  @ApiPropertyOptional({ pattern: version.source }) @whenPresent() @Matches(version)
  programVersion?: string;
  @ApiPropertyOptional({ pattern: version.source }) @whenPresent() @Matches(version)
  rulesVersion?: string;
  @ApiPropertyOptional({ pattern: version.source }) @whenPresent() @Matches(version)
  modelVersion?: string;
}

export class ResolveExceptionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4')
  requestId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1)
  expectedRevision!: number;
  @ApiProperty({ enum: DECISIONS }) @IsIn(DECISIONS)
  reasonCode!: typeof DECISIONS[number];
  @ApiProperty({ enum: EXPECTED }) @IsIn(EXPECTED)
  expectedResult!: typeof EXPECTED[number];
}

export class ExceptionQuery {
  @ApiPropertyOptional({ enum: SOURCES }) @whenPresent() @IsIn(SOURCES)
  source?: typeof SOURCES[number];
  @ApiPropertyOptional({ enum: ['open', 'resolved'] }) @whenPresent() @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';
  @ApiPropertyOptional() @whenPresent() @IsString() @Matches(/^\d{1,13}:[a-f0-9]{64}$/)
  before?: string;
}

class ExceptionMaterialDto {
  @ApiProperty({ enum: ['pult-arrival'] }) kind!: 'pult-arrival';
  @ApiProperty({ format: 'uuid' }) batchId!: string;
  @ApiProperty({ format: 'uuid' }) arrivalId!: string;
}

class SavedDecisionDto extends ResolveExceptionDto {
  @ApiProperty({ description: 'ID сотрудника, принявшего решение' }) actor!: string;
  @ApiProperty({ type: String, format: 'date-time' }) at!: Date;
}

export class ExceptionItemDto extends ExceptionContextDto {
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ enum: ['open', 'resolved'] }) status!: 'open' | 'resolved';
  @ApiProperty() revision!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiPropertyOptional({ type: ExceptionMaterialDto }) material?: ExceptionMaterialDto;
  @ApiPropertyOptional({ type: SavedDecisionDto }) decision?: SavedDecisionDto;
}

export class ExceptionListDto {
  @ApiProperty({ type: [ExceptionItemDto] }) items!: ExceptionItemDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
