import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, IsUUID, Min } from 'class-validator';

/** Узкое намерение закупки: реквизиты позиции и заявки задаёт сервер. */
export class SupplyStockRequestDto {
  @ApiProperty({ type: Number, minimum: 0, exclusiveMinimum: true, description: 'Положительное число в единице измерения позиции' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(Number.MIN_VALUE)
  qty!: number;

  @ApiProperty({
    type: String,
    format: 'uuid',
    pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$',
    description: 'UUIDv4, один на намерение создать заявку. При повторе отправьте тот же ключ с теми же данными.',
  })
  @IsUUID('4')
  clientUid!: string;
}

/** У этого POST нет публичных query-параметров. */
export class SupplyStockRequestQueryDto {}

export class SupplyStockRequestResult {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: 'integer' })
  num!: number;

  @ApiProperty()
  materialId!: string;

  @ApiProperty()
  qty!: number;

  @ApiProperty()
  unit!: string;

  @ApiProperty({ description: 'Текущий статус возвращённой заявки' })
  status!: string;
}

export class SupplyStockRequestListItem {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: 'integer', nullable: true })
  num!: number | null;

  @ApiProperty()
  materialId!: string;

  @ApiProperty()
  qty!: number;

  @ApiProperty()
  unit!: string;

  @ApiProperty({ enum: ['requested', 'in_progress', 'ordered', 'paid'] })
  status!: 'requested' | 'in_progress' | 'ordered' | 'paid';

  @ApiProperty()
  statusLabel!: string;

  @ApiProperty({ type: String, nullable: true })
  supplierName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  invoiceId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  invoiceNo!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  invoiceDeliveryDate!: string | null;
}

export class SupplyStockRequestPage {
  @ApiProperty({ type: [SupplyStockRequestListItem] })
  items!: SupplyStockRequestListItem[];

  @ApiProperty({ type: 'integer', minimum: 0 })
  total!: number;

  @ApiProperty({ type: 'integer', minimum: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 100 })
  limit!: number;
}
