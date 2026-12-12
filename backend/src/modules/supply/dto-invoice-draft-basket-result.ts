import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

class SupplyInvoiceDraftBasketRequest {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ oneOf: [{ type: 'integer' }, { type: 'string' }] })
  num?: number | string;

  @ApiPropertyOptional({ type: String, nullable: true })
  materialId?: string | null;

  @ApiPropertyOptional()
  title?: string;

  @ApiPropertyOptional()
  unit?: string;

  @ApiProperty()
  status!: string;

  @ApiProperty()
  qty!: number;

  @ApiProperty({ type: Number, nullable: true })
  orderedQty!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  unitPrice!: number | null;

  @ApiProperty()
  lineAmount!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  priceHint?: number | null;

  @ApiPropertyOptional()
  notes?: string;
}

/** Поля карточки счёта, которые нужны при сохранении состава корзины. */
export class SupplyInvoiceDraftBasketResult {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: 'integer', minimum: 0 })
  version!: number;

  @ApiProperty({ enum: ['draft', 'issued', 'paid', 'cancelled'] })
  status!: string;

  @ApiProperty()
  partial!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  supplierId?: string | null;

  @ApiPropertyOptional()
  supplierName?: string;

  @ApiPropertyOptional()
  no?: string;

  @ApiPropertyOptional()
  amount?: number;

  @ApiProperty({ type: [SupplyInvoiceDraftBasketRequest] })
  requests!: SupplyInvoiceDraftBasketRequest[];

  @ApiProperty({
    oneOf: [
      {
        type: 'object',
        required: ['kind', 'basketId', 'operationId'],
        properties: {
          kind: { type: 'string', enum: ['order'] },
          basketId: { type: 'string' },
          operationId: { type: 'string', format: 'uuid' },
        },
      },
      {
        type: 'object',
        required: ['kind'],
        properties: { kind: { type: 'string', enum: ['invoice'] } },
      },
    ],
  })
  basketContext!: { kind: 'order'; basketId: string; operationId: string } | { kind: 'invoice' };
}
