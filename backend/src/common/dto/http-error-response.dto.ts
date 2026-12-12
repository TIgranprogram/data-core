import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Формат ответа HttpExceptionFilter. DTO используется только для описания API. */
export class HttpErrorResponseDto {
  @ApiProperty({ type: 'integer' })
  statusCode!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  timestamp!: string;

  @ApiProperty()
  path!: string;

  @ApiProperty()
  method!: string;

  @ApiProperty({ oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] })
  message!: string | string[];

  @ApiPropertyOptional()
  detail?: string;

  @ApiPropertyOptional()
  code?: string;
}
