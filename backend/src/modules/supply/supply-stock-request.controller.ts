import { Body, Controller, Get, Ip, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { HttpErrorResponseDto } from '../../common/dto/http-error-response.dto';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import type { StockScope } from '../../common/stock-scope';
import { StockItemReservationsDto } from '../stock';
import {
  SupplyStockRequestDto, SupplyStockRequestPage, SupplyStockRequestQueryDto, SupplyStockRequestResult,
} from './supply-stock-request.dto';
import { SupplyService } from './supply.service';

@ApiTags('Склад')
@ApiBearerAuth()
@AppSection('stock')
@Controller('stock/items')
export class SupplyStockRequestController {
  constructor(private readonly supply: SupplyService) {}

  @Get(':id/requests')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOperation({
    summary: 'Открытые заявки по складской позиции',
    description: 'Для admin, director, manager и user с доступом к разделу «Склад» и позиции. Сначала новые заявки. Суммы и финансовые примечания не выдаются.',
  })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiOkResponse({ type: SupplyStockRequestPage, description: 'Страница и общее количество открытых заявок по позиции' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Некорректный ID позиции или параметры запроса' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к разделу или позиции' })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto, description: 'Позиция не найдена' })
  list(@Param('id') id: string, @Query() query: StockItemReservationsDto, @StockScoped() scope: StockScope | null) {
    return this.supply.listStockRequests(id, query, scope);
  }

  @Post(':id/request')
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @ApiOperation({
    summary: 'Создать заявку из карточки складской позиции',
    description: 'Для admin и manager с доступом к разделу «Склад» и позиции. Передаются только qty и clientUid. '
      + 'При повторе от того же пользователя с тем же clientUid, позицией, количеством и единицей измерения возвращается текущая заявка без дубля. '
      + 'Доступ к позиции и доступность создания проверяются при каждом запросе.',
  })
  @ApiCreatedResponse({ type: SupplyStockRequestResult, description: 'Созданная заявка или её текущие значения при повторе' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Некорректный ID, тело или параметры запроса либо у позиции не задана единица измерения' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет права на операцию либо доступа к разделу или позиции' })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto, description: 'Позиция не найдена' })
  @ApiConflictResponse({ type: HttpErrorResponseDto, description: 'Создание заявок через API выключено или clientUid уже использован для другой позиции, количества или единицы измерения' })
  create(@Param('id') id: string, @Body() dto: SupplyStockRequestDto,
    @Query() _query: SupplyStockRequestQueryDto, @StockScoped() scope: StockScope | null,
    @Ip() ipAddress: string, @CurrentUser() user?: AuthenticatedUser) {
    return this.supply.createStockRequest(id, dto, user?.id, scope, { userName: user?.username, ipAddress });
  }
}
