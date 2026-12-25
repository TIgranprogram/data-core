import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import type { StockScope } from '../../common/stock-scope';
import {
  SupplyImportArchiveDto, SupplyImportClassifyDto, SupplyImportLinkDto, SupplyImportQueryDto,
  SupplyImportRegisterDto, SupplyImportSelectionDto, SupplyImportVersionDto, SupplyMaxHistoryDto,
} from './dto-supply-imports';
import { SupplyImportsService } from './supply-imports.service';

@ApiTags('Снабжение')
@AppSection('requests')
@Controller('supply/imports')
export class SupplyImportsController {
  constructor(private readonly imports: SupplyImportsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'manager')
  list(@Query() query: SupplyImportQueryDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.list(query, user, scope);
  }

  // При повторе заново проверяем доступ к каждой строке. Запись защищают ключ источника и версия очереди.
  @Post('selection')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'manager')
  selection(@Body() dto: SupplyImportSelectionDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.selection(dto.items, user, scope);
  }

  @Post(':id/confirm-order')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.import.confirm-order', entityType: 'SupplyInvoice' })
  confirmOrder(@Param('id') id: string, @Body() dto: SupplyImportVersionDto,
    @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.confirmOrder(id, dto.version, user, scope);
  }

  @Post('register')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @AuditAction({ action: 'supply.import.register', entityType: 'SupplyImport' })
  register(@Body() dto: SupplyImportRegisterDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.register(dto, user, scope);
  }

  @Post(':id/confirm-history')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @AuditAction({ action: 'supply.import.confirm-history', entityType: 'SupplyInvoice', idParam: 'id' })
  confirmHistory(@Param('id') id: string, @Body() dto: SupplyMaxHistoryDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.confirmHistory(id, dto, user, scope);
  }

  @Post(':id/classify')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @AuditAction({ action: 'supply.import.classify', entityType: 'SupplyImport', idParam: 'id' })
  classify(@Param('id') id: string, @Body() dto: SupplyImportClassifyDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.confirmSource(id, dto, user, scope);
  }

  @Post(':id/archive-original')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @AuditAction({ action: 'supply.import.archive-original', entityType: 'SupplyImport', idParam: 'id' })
  archiveOriginal(@Param('id') id: string, @Body() dto: SupplyImportArchiveDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.confirmSource(id, dto, user, scope);
  }

  @Post(':id/link')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.import.link', entityType: 'SupplyImport', idParam: 'id' })
  link(@Param('id') id: string, @Body() dto: SupplyImportLinkDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.resolve(id, dto.version, user, scope, dto.invoiceId, dto.historicalVat);
  }

  @Post(':id/retry')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.import.retry', entityType: 'SupplyImport', idParam: 'id' })
  retry(@Param('id') id: string, @Body() dto: SupplyImportVersionDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.imports.resolve(id, dto.version, user, scope);
  }
}
