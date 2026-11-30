import { Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Header, HttpCode, Injectable, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { CurrentUser, getAuthenticatedUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import { canSeeMoney } from '../../common/roles-hierarchy';
import { CreateReviewCase, ReviewCaseList, ReviewCaseQuery, ReviewCaseView, ReviewHistoryList, ReviewPageQuery, ReviewRouteReceipt, RouteReviewCases } from './document-review.dto';
import { DocumentReviewService } from './document-review.service';

@Injectable()
export class DocumentReviewAccessGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const user = getAuthenticatedUser(ctx);
    if (!user?.id || user.keyScope || !canSeeMoney(user)) throw new ForbiddenException('Для разбора войдите под сотрудником с доступом к суммам снабжения.');
    return true;
  }
}

@ApiTags('Снабжение')
@Controller('supply/document-review')
@AppSection('requests')
@Roles('admin', 'manager')
@UseGuards(DocumentReviewAccessGuard)
export class DocumentReviewController {
  constructor(private readonly review: DocumentReviewService) {}

  @Post('cases') @HttpCode(200) @Header('Cache-Control', 'no-store') @OwnerIdempotency()
  @ApiOperation({ summary: 'Зарегистрировать документ на разборе без создания заявки и операций учёта' })
  @ApiOkResponse({ type: ReviewCaseView })
  @AuditAction({ action: 'supply.document-review.received', entityType: 'DocumentReviewCase' })
  receive(@Body() input: CreateReviewCase, @CurrentUser() actor: AuthenticatedUser) {
    return this.review.receive(input, actor);
  }

  @Get('cases') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Карточки разбора, по источнику, причине, поставщику и заказу' })
  @ApiOkResponse({ type: ReviewCaseList })
  list(@Query() query: ReviewCaseQuery, @CurrentUser() actor: AuthenticatedUser) {
    return this.review.list(query, actor);
  }

  @Get('cases/:id/history') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'История решений по одной доступной карточке разбора' })
  @ApiOkResponse({ type: ReviewHistoryList })
  history(@Param('id') id: string, @Query() query: ReviewPageQuery, @CurrentUser() actor: AuthenticatedUser) {
    return this.review.history(id, query, actor);
  }

  @Post('route') @HttpCode(200) @Header('Cache-Control', 'no-store') @OwnerIdempotency()
  @ApiOperation({ summary: 'Перенести выбранные карточки между очередями разбора одним решением' })
  @ApiOkResponse({ type: ReviewRouteReceipt })
  @AuditAction({ action: 'supply.document-review.routed', entityType: 'DocumentReviewDecision' })
  route(@Body() input: RouteReviewCases, @CurrentUser() actor: AuthenticatedUser) {
    return this.review.route(input, actor);
  }
}
