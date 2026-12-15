import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import type { StockScope } from '../../common/stock-scope';
import { ImportActionConfirmDto, ImportActionPreviewDto } from './supply-import-action.dto';
import { SupplyImportActionService } from './supply-import-action.service';

@ApiTags('Снабжение')
@AppSection('requests')
@Controller('supply/imports')
export class SupplyImportActionController {
  constructor(private readonly actions: SupplyImportActionService) {}

  @Post('preview')
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  preview(@Body() dto: ImportActionPreviewDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.actions.preview(dto, user, scope);
  }

  @Post('confirm')
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirm(@Body() dto: ImportActionConfirmDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.actions.confirm(dto.token, user, scope);
  }
}
