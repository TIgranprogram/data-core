import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiConflictResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import { canSeeMoney, effectiveRoles } from '../../common/roles-hierarchy';
import type { StockScope } from '../../common/stock-scope';
import { BasketRequestMoveDto, BasketRequestMoveResultDto, CreateBasketDto, OrderBasketDto, OrderBasketResultDto, ReturnBasketOrderDto, ReturnBasketOrderResultDto, SubmitBasketDto, UpdateBasketDto } from './dto-baskets';
import { RequestCartCreateGuard } from './request-cart-create.guard';
import { SupplyBasketService } from './supply-basket.service';
import { SaveBasketTemplateDto } from './dto-basket-templates';
import { SupplyBasketTemplateService } from './supply-basket-template.service';
import { assertBasketProductAccess, BasketProductAccessGuard, canReadBasketProduct } from './basket-product-access';

@ApiTags('Снабжение')
@AppSection('requests')
@Controller('supply/baskets')
export class SupplyBasketController {
  constructor(private readonly baskets: SupplyBasketService, private readonly templates: SupplyBasketTemplateService) {}

  @Get()
  list(@StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser) {
    return this.baskets.list(scope, canSeeMoney(user), user.organizationId, canReadBasketProduct(user));
  }

  @Get(':id')
  get(@Param('id') id: string, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser) {
    return this.baskets.get(id, scope, canSeeMoney(user), user.organizationId, canReadBasketProduct(user));
  }

  @Get(':id/orders/:operationId')
  @Roles('admin', 'director', 'manager', 'user')
  getOrder(@Param('id') id: string, @Param('operationId') operationId: string, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser) {
    return this.baskets.getOrder(id, operationId, scope, canSeeMoney(user), user.organizationId, canReadBasketProduct(user));
  }

  @Post()
  @UseGuards(RequestCartCreateGuard)
  create(@Body() dto: CreateBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    if (dto.productId) assertBasketProductAccess(user);
    return this.baskets.create(dto, user.id, scope, canSeeMoney(user), user.organizationId, canReadBasketProduct(user));
  }

  @Post('request-move')
  @HttpCode(200)
  @ApiOkResponse({ type: BasketRequestMoveResultDto })
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  moveRequests(@Body() dto: BasketRequestMoveDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.baskets.moveRequests(dto, user.id, scope, user.organizationId);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    if (dto.productId !== undefined) assertBasketProductAccess(user);
    if (dto.linkedEdits?.length && user.isOwner !== true && !effectiveRoles(user.role).includes('manager')) {
      throw new ForbiddenException('Менять заявки в корзине может менеджер или администратор');
    }
    return this.baskets.update(id, dto, user.id, scope, canSeeMoney(user), user.organizationId, canReadBasketProduct(user));
  }

  @Post(':id/save-template')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @UseGuards(RequestCartCreateGuard, BasketProductAccessGuard)
  @OwnerIdempotency()
  saveTemplate(@Param('id') id: string, @Body() dto: SaveBasketTemplateDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.templates.save(id, dto, user, scope);
  }

  @Delete(':id')
  @ApiQuery({ name: 'revision', type: Number })
  @HttpCode(204)
  remove(@Param('id') id: string, @Query('revision') revision: string, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser) {
    return this.baskets.remove(id, revision, scope, user.organizationId);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @UseGuards(RequestCartCreateGuard)
  submit(@Param('id') id: string, @Body() dto: SubmitBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.baskets.submit(id, dto, user.id, scope, user.organizationId);
  }

  @Post(':id/order')
  @HttpCode(200)
  @ApiOkResponse({ type: OrderBasketResultDto })
  @Roles('admin', 'manager')
  @UseGuards(RequestCartCreateGuard)
  @OwnerIdempotency()
  order(@Param('id') id: string, @Body() dto: OrderBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    if (dto.mode === 'attachToDraft' && !canSeeMoney(user)) throw new ForbiddenException('Для изменения счёта нужен доступ к деньгам');
    return this.baskets.order(id, dto, user.id, scope, user.organizationId);
  }

  @Post(':id/return-order')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @UseGuards(RequestCartCreateGuard)
  @OwnerIdempotency()
  @ApiOkResponse({ type: ReturnBasketOrderResultDto })
  @ApiConflictResponse({ description: 'Партия, документы или фактические данные изменились' })
  returnOrder(@Param('id') id: string, @Body() dto: ReturnBasketOrderDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.baskets.returnOrder(id, dto.operationId, user.id, scope, user.organizationId, dto.detachInvoice);
  }
}
