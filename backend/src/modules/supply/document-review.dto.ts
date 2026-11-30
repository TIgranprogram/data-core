import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsIn, IsInt, IsMongoId, IsObject, IsString, IsUUID, Length, Matches, Max, Min, ValidateIf, ValidateNested } from 'class-validator';

export const REVIEW_SOURCES = ['max', 'pult'] as const;
export const MAX_SOURCE_GROUPS = ['sportstroyug', 'sportin-yug'] as const;
export type MaxSourceGroup = typeof MAX_SOURCE_GROUPS[number];
export const DOCUMENT_KINDS = ['invoice', 'contract', 'other', 'unknown'] as const;
export const OPEN_REASONS = ['identify', 'duplicate', 'payment', 'receipt', 'allocation', 'conflict'] as const;
export const REVIEW_REASONS = [...OPEN_REASONS, 'reviewed'] as const;
export type ReviewReason = typeof REVIEW_REASONS[number];
const optional = () => ValidateIf((_, value) => value !== undefined);
const trim = () => Transform(({ value }) => typeof value === 'string' ? value.trim() : value);

export class CreateReviewCase {
  @ApiProperty({enum: REVIEW_SOURCES}) @IsIn(REVIEW_SOURCES) source!: typeof REVIEW_SOURCES[number];
  @ApiPropertyOptional({enum:MAX_SOURCE_GROUPS,isArray:true}) @optional()
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2) @ArrayUnique() @IsIn(MAX_SOURCE_GROUPS,{each:true}) sourceGroups?: MaxSourceGroup[];
  @ApiProperty({pattern: '^[a-f0-9]{64}$'}) @Matches(/^[a-f0-9]{64}$/) sourceKey!: string;
  @ApiProperty({enum: DOCUMENT_KINDS}) @IsIn(DOCUMENT_KINDS) kind!: typeof DOCUMENT_KINDS[number];
  @ApiProperty({enum: OPEN_REASONS}) @IsIn(OPEN_REASONS) reason!: typeof OPEN_REASONS[number];
  @ApiPropertyOptional() @optional() @trim() @IsString() @Length(1, 200) supplier?: string;
  @ApiPropertyOptional() @optional() @trim() @IsString() @Length(1, 200) order?: string;
  @ApiPropertyOptional() @optional() @trim() @IsString() @Length(1, 100) number?: string;
  @ApiPropertyOptional({format: 'date'}) @optional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({strict: true}) date?: string;
}
export class ReviewPageQuery {
  @ApiPropertyOptional({minimum: 1, default: 1}) @optional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page?: number;
  @ApiPropertyOptional({minimum: 1, maximum: 200, default: 50}) @optional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
export class ReviewCaseQuery extends ReviewPageQuery {
  @ApiPropertyOptional({enum:MAX_SOURCE_GROUPS}) @optional() @IsIn(MAX_SOURCE_GROUPS) sourceGroup?: MaxSourceGroup;
  @ApiPropertyOptional({enum: REVIEW_REASONS}) @optional() @IsIn(REVIEW_REASONS) reason?: ReviewReason;
  @ApiPropertyOptional({enum: REVIEW_SOURCES}) @optional() @IsIn(REVIEW_SOURCES) source?: typeof REVIEW_SOURCES[number];
  @ApiPropertyOptional() @optional() @trim() @IsString() @Length(1, 200) supplier?: string;
  @ApiPropertyOptional() @optional() @trim() @IsString() @Length(1, 200) order?: string;
}
export class ReviewCaseVersion {
  @ApiProperty() @IsMongoId() id!: string;
  @ApiProperty({minimum: 1}) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!: number;
}
export class RouteReviewCases {
  @ApiProperty({format:'uuid'}) @IsUUID('4') requestId!: string;
  @ApiProperty({type:[ReviewCaseVersion], minItems:1, maxItems:100})
  @IsArray() @IsObject({each:true}) @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique((row: ReviewCaseVersion | null) => typeof row?.id === 'string' ? row.id.toLowerCase() : undefined)
  @ValidateNested({each:true}) @Type(() => ReviewCaseVersion) items!: ReviewCaseVersion[];
  @ApiProperty({enum: REVIEW_REASONS}) @IsIn(REVIEW_REASONS) reason!: ReviewReason;
  @ApiProperty() @trim() @IsString() @Length(1, 500) note!: string;
}
export class RoutedReviewCase extends ReviewCaseVersion {
  @ApiProperty({enum:REVIEW_REASONS}) reason!: ReviewReason;
}
export class ReviewCaseView extends RoutedReviewCase {
  @ApiPropertyOptional({enum:MAX_SOURCE_GROUPS,isArray:true}) sourceGroups?: MaxSourceGroup[];
  @ApiProperty({enum:REVIEW_SOURCES}) source!: typeof REVIEW_SOURCES[number];
  @ApiProperty() sourceKey!: string;
  @ApiProperty({enum:DOCUMENT_KINDS}) kind!: typeof DOCUMENT_KINDS[number];
  @ApiPropertyOptional() supplier?: string;
  @ApiPropertyOptional() order?: string;
  @ApiPropertyOptional() number?: string;
  @ApiPropertyOptional({format:'date'}) date?: string;
  @ApiPropertyOptional() note?: string;
}
export class ReviewCaseList {
  @ApiProperty({type:[ReviewCaseView]}) items!: ReviewCaseView[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}
export class ReviewRouteReceipt {
  @ApiProperty({format:'uuid'}) requestId!: string;
  @ApiProperty({type:[RoutedReviewCase]}) items!: RoutedReviewCase[];
}
export class ReviewHistoryEntry {
  @ApiProperty({format: 'date-time', type: String}) changedAt!: Date;
  @ApiProperty() by!: string;
  @ApiProperty({enum: REVIEW_REASONS}) previousReason!: ReviewReason;
  @ApiProperty({enum: REVIEW_REASONS}) reason!: ReviewReason;
  @ApiProperty() revision!: number;
  @ApiProperty() note!: string;
}
export class ReviewHistoryList {
  @ApiProperty({type: [ReviewHistoryEntry]}) items!: ReviewHistoryEntry[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}
