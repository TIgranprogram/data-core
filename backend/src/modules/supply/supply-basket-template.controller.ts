import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import type { StockScope } from '../../common/stock-scope';
import { BasketTemplateOrderResultDto, OrderBasketTemplateDto } from './dto-basket-templates';
import { RequestCartCreateGuard } from './request-cart-create.guard';
import { SupplyBasketTemplateService } from './supply-basket-template.service';
import { BasketProductAccessGuard } from './basket-product-access';

@ApiTags('Снабжение')
@AppSection('requests')
@UseGuards(BasketProductAccessGuard)
@Controller('supply/basket-templates')
export class SupplyBasketTemplateController {
  constructor(private readonly templates: SupplyBasketTemplateService) {}

  @Get()
  @Roles('admin', 'manager', 'user')
  @ApiQuery({ name: 'productId', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  list(@Query() q: Record<string, string>, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.templates.list(q, user, scope);
  }

  @Get('products')
  @Roles('admin', 'manager')
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  products(@Query() q: Record<string, string>, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.productsList(q, user);
  }

  @Get(':id/preview')
  @Roles('admin', 'manager', 'user')
  @ApiQuery({ name: 'qty', required: false })
  preview(@Param('id') id: string, @Query('qty') qty: string | undefined, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.templates.preview(id, qty, user, scope);
  }

  @Get(':id')
  @Roles('admin', 'manager', 'user')
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.templates.get(id, user, scope);
  }

  @Post(':id/order')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @UseGuards(RequestCartCreateGuard)
  @OwnerIdempotency()
  @ApiOkResponse({ type: BasketTemplateOrderResultDto })
  order(@Param('id') id: string, @Body() dto: OrderBasketTemplateDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.templates.order(id, dto, user, scope);
  }
}
