import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiQuery, ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import type { StockScope } from '../../common/stock-scope';
import { CreateBasketDto, SubmitBasketDto, UpdateBasketDto } from './dto-baskets';
import { RequestCartCreateGuard } from './request-cart-create.guard';
import { SupplyBasketService } from './supply-basket.service';

@ApiTags('Снабжение')
@AppSection('requests')
@Controller('supply/baskets')
export class SupplyBasketController {
  constructor(private readonly baskets: SupplyBasketService) {}

  @Get()
  list(@StockScoped() scope: StockScope | null) {
    return this.baskets.list(scope);
  }

  @Get(':id')
  get(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    return this.baskets.get(id, scope);
  }

  @Post()
  @UseGuards(RequestCartCreateGuard)
  create(@Body() dto: CreateBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.baskets.create(dto, user.id, scope);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.baskets.update(id, dto, user.id, scope);
  }

  @Delete(':id')
  @ApiQuery({ name: 'revision', type: Number })
  @HttpCode(204)
  remove(@Param('id') id: string, @Query('revision') revision: string, @StockScoped() scope: StockScope | null) {
    return this.baskets.remove(id, revision, scope);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @UseGuards(RequestCartCreateGuard)
  submit(@Param('id') id: string, @Body() dto: SubmitBasketDto, @CurrentUser() user: AuthenticatedUser, @StockScoped() scope: StockScope | null) {
    return this.baskets.submit(id, dto, user.id, scope);
  }
}
