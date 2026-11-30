import { Body, Controller, Header, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import type { StockScope } from '../../common/stock-scope';
import { DocumentReviewAccessGuard } from './document-review.controller';
import { MaxInvoiceInput, MaxInvoiceIntake, MaxInvoiceReceipt } from './max-invoice.dto';
import { MaxInvoiceService } from './max-invoice.service';

@ApiTags('Снабжение')
@Controller('supply/invoices')
@AppSection('requests')
@Roles('admin', 'manager')
@UseGuards(DocumentReviewAccessGuard)
export class MaxInvoiceController {
  constructor(private readonly service: MaxInvoiceService) {}

  @Post('max-intake') @HttpCode(200) @Header('Cache-Control', 'no-store') @OwnerIdempotency()
  @ApiOperation({ summary: 'Создать по проверенным реквизитам MAX счёт, строки и операционную отметку' })
  @ApiOkResponse({ type: MaxInvoiceReceipt })
  @AuditAction({ action: 'supply.invoice.max-intake', entityType: 'SupplyInvoice' })
  create(@Body() input: MaxInvoiceIntake, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(input, user, scope);
  }

  @Post(':id/max-confirmation') @HttpCode(200) @Header('Cache-Control', 'no-store') @OwnerIdempotency()
  @ApiOperation({ summary: 'Зафиксировать операционный этап по сверенной квитанции MAX' })
  @ApiOkResponse({ type: MaxInvoiceReceipt })
  confirm(@Param('id') id: string, @Body() input: MaxInvoiceInput, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser) {
    return this.service.confirm(id, input, user, scope);
  }
}
