import { Body, Controller, Get, HttpCode, Param, Post, Query, Res, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiNotFoundResponse, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { keyScopeViolation } from '../../common/guards/key-scope';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { HttpErrorResponseDto } from '../../common/dto/http-error-response.dto';
import { MoneyMaskInterceptor } from '../../common/interceptors/money-mask.interceptor';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { canSeeMoney } from '../../common/roles-hierarchy';
import { AssignOrdersDto, MoveContractDto, ProductionStageDto } from './dto';
import { ProductionOrdersService } from './production-orders.service';

/**
 * Заказы производства: договоры с одним «№ заказа» (productionNo) — один заказ; договор без № — отдельный.
 * `:key` — № заказа («21-26») или id договора без №.
 */
@ApiTags('Заказы производства')
@UseInterceptors(MoneyMaskInterceptor)
@AppSection('salesorders')
@Controller('production-orders')
export class ProductionOrdersController {
  constructor(private readonly svc: ProductionOrdersService) {}

  @Get()
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'search', required: false, description: 'как у /salesorders; заказ находится, если подошёл любой его договор' })
  @ApiQuery({ name: 'sort', required: false, description: 'productionNo | deadline | customer | createdAt; «-» — по убыванию (умолч. -createdAt)' })
  @ApiQuery({ name: 'filter', required: false, description: 'active | shipped | closed | done | all — по этапу заказа (самый отстающий договор)' })
  @ApiQuery({ name: 'stage', required: false }) @ApiQuery({ name: 'companyId', required: false }) @ApiQuery({ name: 'priority', required: false })
  @ApiQuery({ name: 'from', required: false }) @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'overdue', required: false, description: '1 — только просроченные: срок прошёл, этап не «отгружен»/«закрыт»' })
  @ApiQuery({ name: 'productId', required: false, description: 'ID изделий через запятую: найденный по живой позиции заказ возвращается целиком' })
  @ApiQuery({ name: 'linePreviews', required: false, description: '1 — добавить positionThumbs, до четырёх разных фотографий позиций по порядку заказа' })
  list(@Query() q: Record<string, string>) {
    return this.svc.list(q);
  }

  @Get('unassigned')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'q', required: false }) @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  unassigned(@Query() q: Record<string, string>) {
    return this.svc.unassigned(q);
  }

  /** Привязать договоры без № к новому заказу (без productionNo) или существующему. */
  @Post('assign')
  @HttpCode(200)
  @Roles('admin', 'manager')
  assign(@Body() dto: AssignOrdersDto) {
    return this.svc.assign(dto.contractIds, dto.productionNo);
  }

  /** Перенести договор в другой заказ производства (нельзя при выдачах со склада и отгрузках). */
  @Post(':key/move-contract')
  @HttpCode(200)
  @Roles('admin', 'manager')
  moveContract(@Param('key') key: string, @Body() dto: MoveContractDto) {
    return this.svc.moveContract(key, dto.contractId, dto.toProductionNo);
  }

  /** Производственный лист заказа (PDF А4): фото, маршрут изготовления, проектирование; без цен. */
  @Get(':key/pdf')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'PDF позиций производственного заказа',
    description: 'Ключ — номер заказа или идентификатор договора без номера производства. '
      + 'Требуется доступ к разделу «Заказы» и подходящая роль. Для машинного ключа также проверяется область доступа.',
  })
  @ApiOkResponse({
    description: 'Производственный лист без цен. Юридические примечания доступны при наличии права на финансовые данные.',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
    headers: {
      'Content-Type': { schema: { type: 'string', enum: ['application/pdf'] } },
      'Content-Disposition': {
        description: 'Открытие в браузере (inline), имя файла в filename и имя в UTF-8 в filename*',
        schema: { type: 'string' },
      },
      'Content-Length': { description: 'Размер файла в байтах', schema: { type: 'integer', minimum: 0 } },
    },
  })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется действующая авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к операции по роли, разделу или правам машинного ключа' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Нет действующих договоров для печати' })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto, description: 'Заказ или договор не найден' })
  async pdf(@Param('key') key: string, @CurrentUser() user: AuthenticatedUser, @Res() res: Response) {
    const r = await this.svc.pdf(key, canSeeMoney(user));
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="order.pdf"; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
      'Content-Length': String(r.buf.length),
    });
    res.end(r.buf);
  }

  @Get(':key')
  @Roles('admin', 'director', 'manager', 'user')
  get(@Param('key') key: string, @CurrentUser() user?: AuthenticatedUser) {
    return this.svc.get(key, this.see(user));
  }

  /** Готовность к отгрузке: пункты проверки с подсказкой. Только подсказка — этап ставит человек. */
  @Get(':key/readiness')
  @Roles('admin', 'director', 'manager', 'user')
  readiness(@Param('key') key: string) {
    return this.svc.readiness(key);
  }

  /** Этап «ко всем договорам»: подтягивает отстающие до выбранного; ответ — карточка + `changed` (id изменённых договоров) + `warnings` (для «ready», если не все проверки пройдены). */
  @Post(':key/stage')
  @HttpCode(200)
  @Roles('admin', 'manager')
  setStage(@Param('key') key: string, @Body() dto: ProductionStageDto, @CurrentUser() user?: AuthenticatedUser) {
    return this.svc.setStage(key, dto.stage, this.see(user), dto.requireDistribution, dto.expectedOrderIds, dto.selectedOrderIds);
  }

  private see(user?: AuthenticatedUser) {
    const open = openSectionsFor(user);
    return { requests: sectionOpen(open, 'requests'), stock: sectionOpen(open, 'stock'), design: sectionOpen(open, 'design'), work: !!user && sectionOpen(open, 'work') && !keyScopeViolation(user.keyScope, 'GET', '/api/work-tasks') };
  }
}
