import { ApiProperty, ApiPropertyOptional, IntersectionType, OmitType, PickType } from '@nestjs/swagger';
import { SupplyInvoiceIntakeDto } from './dto-invoice-intake';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsInt, IsMongoId, IsNumber, IsObject, IsPositive, IsString, Length, Matches, Max, Min, ValidateIf, ValidateNested } from 'class-validator';

export class MaxInvoiceExpectedLine {
  @ApiProperty() @IsMongoId() id!: string;
  @ApiProperty() @IsString() @Length(1, 500) title!: string;
  @ApiProperty() @IsNumber() @IsPositive() qty!: number;
  @ApiProperty() @IsString() @Length(1, 50) unit!: string;
  @ApiProperty() @IsNumber({maxDecimalPlaces:2}) @Min(0) priceHint!: number;
  @ApiProperty() @IsNumber({maxDecimalPlaces:2}) @Min(0) sourceUnitPrice!: number;
  @ApiProperty() @IsNumber({maxDecimalPlaces:2}) @Min(0) sourceLineAmount!: number;
}

export class MaxInvoiceEvidence extends PickType(SupplyInvoiceIntakeDto, ['currency', 'vatMode', 'vatRate', 'vatAmount'] as const) {
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) sourceKey!: string;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) sourceSha256!: string;
  @ApiProperty({ format: 'date-time' }) @Matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/) @IsDateString({ strict: true }) appearedAt!: string;
  @ApiPropertyOptional() @ValidateIf((_, v) => v !== undefined) @IsMongoId() fileId?: string;
  @ApiProperty() @IsString() @Length(1, 100) no!: string;
  @ApiProperty({ format: 'date' }) @Matches(/^\d{4}-\d\d-\d\d$/) @IsDateString({ strict: true }) date!: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) gross!: number;
  @ApiProperty() @IsMongoId() supplierId!: string;
  @ApiProperty() @IsMongoId() payerCompanyId!: string;
}

export class MaxInvoiceInput extends MaxInvoiceEvidence {
  @ApiProperty({minimum:0}) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) expectedVersion!: number;
  @ApiProperty({type:[MaxInvoiceExpectedLine],description:'Состав и цены первички, сверенные с позициями выбранного счёта'})
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsObject({each:true})
  @Type(() => MaxInvoiceExpectedLine) @ValidateNested({each:true}) expectedLines!: MaxInvoiceExpectedLine[];
}

export class MaxInvoiceReceipt {
  @ApiProperty() invoiceId!: string;
  @ApiProperty() sourceKey!: string;
  @ApiProperty() sourceSha256!: string;
  @ApiProperty({ format: 'date-time' }) appearedAt!: string;
  @ApiProperty({ enum: ['received_direct', 'awaiting_receipt'] }) stage!: 'received_direct' | 'awaiting_receipt';
  @ApiPropertyOptional({ format: 'date' }) receivedDate?: string;
}

export type MaxInvoiceStage = Pick<MaxInvoiceReceipt, 'invoiceId' | 'stage' | 'receivedDate'>;

export class MaxInvoiceIntake extends IntersectionType(
  OmitType(MaxInvoiceEvidence, ['fileId'] as const),
  PickType(SupplyInvoiceIntakeDto, ['lines'] as const),
) {}
