import { SupplyImportsService } from './supply-imports.service';
import { canReadBasketProduct } from './basket-product-access';
import { invoiceFieldScope } from './invoice-extra-fields';
import { UndatedInvoicePaymentDto, RevokeUndatedInvoicePaymentDto } from './dto-invoice';
import { canCreateRequestCart, canSeeMoney, effectiveRoles } from '../../common/roles-hierarchy';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { RequestCartCreateGuard } from './request-cart-create.guard';
import { CreateInvoicePaymentDto, VoidInvoicePaymentDto, LegacyPayInvoiceDto } from './dto-invoice';
import { AppSection, AppSectionFree } from '../../common/decorators/app-section.decorator';
import { BadRequestException, Body, Controller, ForbiddenException, Delete, Get, HttpCode, Ip, Param, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { MoneyMaskInterceptor } from '../../common/interceptors/money-mask.interceptor';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiBody, ApiConflictResponse, ApiConsumes, ApiForbiddenResponse, ApiHeader,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse, getSchemaPath,
} from '@nestjs/swagger';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { HttpErrorResponseDto } from '../../common/dto/http-error-response.dto';
import { ConfirmTokenGuard } from '../../common/guards/confirm-token.guard';
import { OwnerIdempotency } from '../../common/idempotency/owner-idempotency.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import type { StockScope } from '../../common/stock-scope';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { CreateSupplyRequestDto, PatchSupplyRequestDto, RestoreSupplyRequestDeliveryNoteDto, RestoreSupplyRequestNoteDto, SupplyBulkDto, SupplyPhotoDto, SupplyReceiveDto } from './dto';
import { OrderInWorkDto, OrderInWorkResultDto } from './order-in-work.dto';
import { SupplyService } from './supply.service';
import { SupplierExcelService } from './supplier-excel.service';
import { SupplierCatalogService } from './supplier-catalog.service';
import { AttachFreeInvoiceDraftDto, AdminOverrideDto, AddInvoiceRequestsDto, CorrectInvoiceSupplierDto, CreateInvoicesDto, MergeInvoicesDto, ReturnInvoiceBasketLinesDto, PatchInvoiceDto, PatchInvoiceDraftBasketDto, PatchInvoiceDraftCompositionDto, PatchInvoiceLineDto, ReceiveInvoiceDto } from './dto-invoice';
import { SupplyInvoiceDraftBasketResult } from './dto-invoice-draft-basket-result';
import { SupplyDraftBasketReplayGuard, SupplyDraftMergeReplayGuard } from './supply-draft-basket-replay.guard';
import { SupplyReceiveAccessGuard } from './supply-receive-access.guard';
import { SupplyInvoiceService } from './supply-invoice.service';
import { CatalogBulkDto, CatalogItemDto, CatalogItemPatchDto } from './dto-catalog';
import { SupplierCatalogPageDto, SupplierCatalogRowDto } from './supplier-catalog-response.dto';
import { SupplyRequestPatchResultDto } from './supply-request-patch-result.dto';

// Для внешних организаций и машинных ключей сохраняем прежний состав ответа прайсов.
const canReadCatalogSize = (user?: AuthenticatedUser) =>
  !!user?.role && !user.keyScope && user.organizationId == null && sectionOpen(openSectionsFor(user), 'stock');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Двухшаговый обход (ЗЯ-1b): план при `?dryRun=1` и когда подтверждения нет; выполнение — только с `confirm: true`. */
const isDry = (q: string | undefined, dto: AdminOverrideDto) => q === '1' || q === 'true' || dto.confirm !== true;

/** Склады (WZ): импорт и массовая запись каталога / прайсов создаёт заявки и позиции по всем категориям — роли с ограничением по складу закрыто. */
const noScoped = (scope: StockScope | null) => {
  if (scope) throw new ForbiddenException('Загрузка прайсов и каталога доступна ролям без ограничения по складу');
};

/** Заявки снабжения на общей коллекции CRM `supplyrequests`. Роли — как в CRM kppdf. */
@ApiTags('Снабжение')
@UseInterceptors(MoneyMaskInterceptor) // суммы — денежным ролям, включая менеджера (common/roles-hierarchy.ts)
@AppSection('requests')
@Controller('supply')
export class SupplyController {
  constructor(
    private readonly supply: SupplyService,
    private readonly excel: SupplierExcelService,
    private readonly catalog: SupplierCatalogService,
    private readonly invoices: SupplyInvoiceService,
    private readonly imports: SupplyImportsService,
  ) {}

// ───────── Счета поставщиков: заявки группой → черновик счёта (по поставщику) → выставлен → оплачен ─────────
  @Post('invoices')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.created', entityType: 'SupplyInvoice' })
  async createInvoices(@Body() dto: CreateInvoicesDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.invoices.assertRequests(dto.requestIds, scope);
    return this.invoices.create(dto.requestIds, user?.id);
  }

  @Get('invoices')
  @ApiQuery({ name: 'articleId', required: false, description: 'Статья с потомками; none — есть видимая строка без статьи. Суммы целых отобранных счетов' })
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'status', required: false, description: 'через запятую: draft, issued, paid, cancelled' })
  @ApiQuery({ name: 'supplierId', required: false }) @ApiQuery({ name: 'q', required: false, description: '№ счёта, поставщик, название или артикул видимой позиции (до 256 символов и 12 разных слов)' })
  @ApiQuery({ name: 'contract', required: false, description: 'none — без договора, has — с договором' })
  @ApiQuery({ name: 'from', required: false }) @ApiQuery({ name: 'to', required: false }) @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  listInvoices(@Query() q: Record<string, string>, @StockScoped() scope: StockScope | null) {
    return this.invoices.list(q, scope);
  }

  @Get('invoices/:id')
  @Roles('admin', 'director', 'manager', 'user')
  getInvoice(@Param('id') id: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.invoices.get(id, scope, invoiceFieldScope(user), { organizationId: user?.organizationId, showProduct: canReadBasketProduct(user) });
  }

  @Patch('invoices/:id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.updated', entityType: 'SupplyInvoice', idParam: 'id' })
  async updateInvoice(@Param('id') id: string, @Body() dto: PatchInvoiceDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.invoices.assertWhole(id, scope);
    if ((dto.attachment || dto.draftVersion !== undefined) && !canSeeMoney(user)) throw new ForbiddenException('Для ввода сумм нужен доступ к деньгам');
    return this.invoices.update(id, dto, user?.id, scope, invoiceFieldScope(user), user?.organizationId);
  }

  @Post('invoices/:id/correct-supplier')
  @HttpCode(200)
  @Roles('admin')
  @ApiOperation({ summary: 'Исправить поставщика принятого или фактически оплаченного счёта', description: 'Только администратор или владелец с полным доступом к строкам. Снимает старый договор. Оплаты и приёмка не переписываются.' })
  @ApiOkResponse({ description: 'Обновлённая карточка счёта (как GET)' })
  @ApiBadRequestResponse({ description: 'Неверные поля, поставщик или подтверждение' })
  @ApiForbiddenResponse({ description: 'Нет прав администратора или доступа ко всем строкам' })
  @ApiNotFoundResponse({ description: 'Счёт не найден' })
  @ApiConflictResponse({ description: 'Устаревшая версия, дубль, недопустимое состояние или нужна сверка' })
  async correctInvoiceSupplier(@Param('id') id: string, @Body() dto: CorrectInvoiceSupplierDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.invoices.correctSupplier(id, dto, this.actorOf(user), scope);
  }

  private draftLineEdit(rawVersion: unknown, scope: StockScope | null, user?: AuthenticatedUser) {
    if (rawVersion === undefined) return undefined;
    if (typeof rawVersion !== 'string' || !/^\d+$/.test(rawVersion) || (!Number.isSafeInteger(Number(rawVersion)) || Number(rawVersion) === Number.MAX_SAFE_INTEGER)) {
      throw new BadRequestException('Укажите целую версию черновика');
    }
    if (!canSeeMoney(user)) throw new ForbiddenException('Для изменения состава счёта нужен доступ к деньгам');
    return { version: Number(rawVersion), scope, fieldScope: invoiceFieldScope(user) };
  }

  @Patch('invoices/:id/draft-basket')
  @UseGuards(SupplyDraftBasketReplayGuard)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.updated', entityType: 'SupplyInvoice', idParam: 'id' })
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Сохранить состав корзины в черновике её счёта одной транзакцией',
    description: 'Для admin и manager с доступом к разделу «Заявки», деньгам и всем строкам счёта. '
      + 'Для добавления строк нужно право создавать заявки из каталога. Изменять можно черновик без номера с доступной исходной операцией корзины, без отдельного расчёта валюты или НДС и без оплаты или приёмки. '
      + 'Передайте текущую версию счёта и прежнее количество для каждой изменяемой строки. При 409 перечитайте карточку. '
      + 'Повтор с прежней версией без сохранённого ответа даёт 409. Ключ повтора передаётся заголовком отдельно от operationId.',
  })
  @ApiHeader({
    name: 'Idempotency-Key', required: false, schema: { type: 'string' },
    description: 'Повтор с тем же ключом, пользователем, учётными данными, адресом и нагрузкой может вернуть сохранённый успешный ответ без новой записи. '
      + 'Перед возвратом проверяются текущие права и доступ ко всем строкам сохранённого ответа. Если доступ утрачен, сервер возвращает 403 без содержимого этих строк. '
      + 'Если для ключа уже сохранён ответ, изменение нагрузки или параметров запроса даёт 409 IDEMPOTENCY_KEY_REUSED. '
      + 'На одновременные первые запросы сохранённый ответ ещё может отсутствовать.',
  })
  @ApiOkResponse({ type: SupplyInvoiceDraftBasketResult, description: 'Обновлённая карточка счёта с новой версией и строками. Схема описывает поля для сохранения состава. Карточка может содержать дополнительные доступные поля.' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Некорректный ID, версия или состав. Нужна хотя бы одна правка, в счёте должна остаться хотя бы одна заявка.' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет права на операцию, доступа к разделу, деньгам, строкам счёта или исходной корзине. Применяется и при повторе.' })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto, description: 'Счёт или исходная корзина не найдены' })
  @ApiConflictResponse({ type: HttpErrorResponseDto, description: 'Не совпадают версия или прежнее количество, изменились состав, состояние или привязка, либо ключ уже использован с другой нагрузкой' })
  async patchInvoiceDraftBasket(@Param('id') id: string, @Body() dto: PatchInvoiceDraftBasketDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.saveDraftComposition(id, dto, scope, user);
  }

  @Patch('invoices/:id/draft-composition')
  @UseGuards(SupplyDraftBasketReplayGuard)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.updated', entityType: 'SupplyInvoice', idParam: 'id' })
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Сохранить полный состав самостоятельного или смешанного черновика',
    description: 'Действуют те же ограничения версии, роли, валюты, оплаты и приёмки, что для draft-basket. Сервер проверяет происхождение строк. Новые строки не создают корзину.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ type: SupplyInvoiceDraftBasketResult })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto })
  @ApiConflictResponse({ type: HttpErrorResponseDto })
  async patchInvoiceDraftComposition(@Param('id') id: string, @Body() dto: PatchInvoiceDraftCompositionDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.saveDraftComposition(id, dto, scope, user);
  }

  private async saveDraftComposition(id: string, dto: PatchInvoiceDraftCompositionDto | PatchInvoiceDraftBasketDto,
    scope: StockScope | null, user?: AuthenticatedUser) {
    const draft = this.draftLineEdit(String(dto.version), scope, user)!;
    if (dto.items?.length && !canCreateRequestCart(user)) {
      throw new ForbiddenException('Для роли выключено создание заявок из каталога');
    }
    await this.invoices.assertWhole(id, scope);
    return this.invoices.patchDraftBasket(id, dto, draft, user!.id, user?.organizationId);
  }

  /** Добавить заявки в готовый счёт (группа по одному счёту). */
  @Post('invoices/:id/requests')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @ApiQuery({ name: 'draftVersion', required: false, type: Number, description: 'Версия черновика. Чужой состав — 403, устаревшая версия или история оплаты/приёмки — 409' })
  @AuditAction({ action: 'supply.invoice.requests_added', entityType: 'SupplyInvoice', idParam: 'id' })
  async addInvoiceRequests(@Param('id') id: string, @Body() dto: AddInvoiceRequestsDto, @StockScoped() scope: StockScope | null, @Query('draftVersion') draftVersion: unknown, @CurrentUser() user?: AuthenticatedUser) {
    const draft = this.draftLineEdit(draftVersion, scope, user);
    await this.invoices.assertWhole(id, scope);
    await this.invoices.assertRequests(dto.requestIds, scope);
    return this.invoices.addRequests(id, dto.requestIds, dto.reason, user?.id, draft);
  }

  /** Правка цены строки счёта: unitPrice или lineAmount; amount пересчитывается из строк. */
  @Patch('invoices/:id/lines/:lineId')
  @Roles('admin', 'manager')
  @ApiQuery({ name: 'draftVersion', required: false, type: Number, description: 'Версия черновика. Чужой состав — 403, устаревшая версия или история оплаты/приёмки — 409' })
  @AuditAction({ action: 'supply.invoice.line_updated', entityType: 'SupplyInvoice', idParam: 'id' })
  async updateInvoiceLine(@Param('id') id: string, @Param('lineId') lineId: string, @Body() dto: PatchInvoiceLineDto, @StockScoped() scope: StockScope | null, @Query('draftVersion') draftVersion: unknown, @CurrentUser() user?: AuthenticatedUser) {
    const draft = this.draftLineEdit(draftVersion, scope, user);
    await this.invoices.assertWhole(id, scope);
    return this.invoices.updateLine(id, lineId, dto, user?.id, { id: user?.id, role: user?.role, isOwner: user?.isOwner, username: user?.username }, false, draft);
  }

  /** Убрать строку из счёта до приёмки (заявка остаётся, возвращается в «Заказать»); из оплаченного — только админ. */
  @Delete('invoices/:id/lines/:lineId')
  @Roles('admin', 'manager')
  @ApiQuery({ name: 'draftVersion', required: false, type: Number, description: 'Версия черновика. Чужой состав — 403, устаревшая версия или история оплаты/приёмки — 409' })
  @AuditAction({ action: 'supply.invoice.line_removed', entityType: 'SupplyInvoice', idParam: 'id' })
  async removeInvoiceLine(@Param('id') id: string, @Param('lineId') lineId: string, @StockScoped() scope: StockScope | null, @Query('draftVersion') draftVersion: unknown, @CurrentUser() user?: AuthenticatedUser) {
    const draft = this.draftLineEdit(draftVersion, scope, user);
    await this.invoices.assertWhole(id, scope);
    return this.invoices.removeLine(id, lineId, user?.id, { id: user?.id, role: user?.role, isOwner: user?.isOwner, username: user?.username }, draft);
  }

  /** Предпросмотр объединения двух счетов: ничего не меняет. */
  @Get('invoices/:id/merge-preview')
  @Roles('admin', 'manager')
  @ApiQuery({ name: 'mode', required: false, enum: ['basketDraft'] })
  @ApiQuery({ name: 'sourceBasketId', required: false })
  @ApiQuery({ name: 'sourceOperationId', required: false })
  @ApiQuery({ name: 'moveRequestIds', type: [String], required: false })
  async mergePreview(@Param('id') id: string, @Query('targetId') targetId: string, @StockScoped() scope: StockScope | null,
    @CurrentUser() user?: AuthenticatedUser, @Query('mode') mode?: string, @Query('sourceBasketId') sourceBasketId?: string,
    @Query('sourceOperationId') sourceOperationId?: string, @Query('moveRequestIds') moved?: string | string[]) {
    if (!targetId) throw new BadRequestException('Укажите targetId — счёт, с которым объединяем');
    if (mode === 'basketDraft') {
      if (!user?.id || !canSeeMoney(user)) throw new ForbiddenException('Для объединения черновиков нужен доступ к деньгам');
      const rawMove = moved === undefined ? undefined : [moved].flat();
      const moveRequestIds = rawMove?.every(value => typeof value === 'string') ? rawMove.flatMap(value => value.split(',')) : undefined;
      if ((moved !== undefined && !moveRequestIds?.length) || moveRequestIds?.some(key => !/^[a-f0-9]{24}$/i.test(key))) throw new BadRequestException('Укажите ID переносимых заявок');
      return this.invoices.basketDraftMergePreview(id, { targetId, sourceBasketId, sourceOperationId, moveRequestIds },
        { scope, organizationId: user.organizationId, fieldScope: invoiceFieldScope(user), actorId: user.id });
    }
    if (mode !== undefined || sourceBasketId !== undefined || sourceOperationId !== undefined || moved !== undefined) {
      throw new BadRequestException('Исходная корзина может быть указана только для черновика доски');
    }
    await this.invoices.assertWhole(id, scope);
    await this.invoices.assertWhole(targetId, scope);
    return this.invoices.mergePreview(id, targetId, this.actorOf(user));
  }

  /** Явное объединение двух счетов (append / mergeSameRequest / replaceLines) с журналом и аудитом. */
  @Post('invoices/:id/merge')
  @UseGuards(SupplyDraftMergeReplayGuard)
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.merged', entityType: 'SupplyInvoice', idParam: 'id' })
  @ApiOperation({ summary: 'Объединить счета; basketDraft переносит одну группу доски между черновиками одного поставщика' })
  async mergeInvoices(@Param('id') id: string, @Body() dto: MergeInvoicesDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (dto.mode === 'basketDraft') {
      if (!user?.id || !canSeeMoney(user)) throw new ForbiddenException('Для объединения черновиков нужен доступ к деньгам');
      return this.invoices.mergeBasketDrafts(id, dto, { scope, organizationId: user.organizationId,
        fieldScope: invoiceFieldScope(user), actorId: user.id, showProduct: canReadBasketProduct(user) });
    }
    if ([dto.sourceVersion, dto.targetVersion, dto.sourceRequestIds, dto.targetRequestIds, dto.operationId,
      dto.sourceBasketId, dto.sourceOperationId, dto.moveRequestIds].some(value => value !== undefined)) {
      throw new BadRequestException('Состав и версии корзин относятся только к объединению черновиков доски');
    }
    await this.invoices.assertWhole(id, scope);
    await this.invoices.assertWhole(dto.targetId, scope);
    return this.invoices.merge(id, dto.targetId, dto.strategy ?? 'append', this.actorOf(user));
  }

  @Post('invoices/:id/attach-free-draft')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @ApiOperation({ summary: 'Добавить свободные заявки или заказанные позиции корзины без счёта в черновик одного поставщика' })
  async attachFreeInvoiceDraft(@Param('id') id: string, @Body() dto: AttachFreeInvoiceDraftDto,
    @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!user?.id || !canSeeMoney(user)) throw new ForbiddenException('Для изменения состава счёта нужен доступ к деньгам');
    return this.invoices.attachFreeInvoiceDraft(id, dto, { scope, organizationId: user.organizationId,
      fieldScope: invoiceFieldScope(user), actorId: user.id, showProduct: canReadBasketProduct(user) });
  }

  @Post('invoices/:id/return-basket-lines')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @ApiOperation({ summary: 'Вернуть выбранные позиции черновика в исходную или совместимую корзину' })
  async returnInvoiceBasketLines(@Param('id') id: string, @Body() dto: ReturnInvoiceBasketLinesDto,
    @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!user?.id || !canSeeMoney(user)) throw new ForbiddenException('Для возврата позиций счёта нужен доступ к деньгам');
    return this.invoices.returnBasketLines(id, dto, { scope, organizationId: user.organizationId,
      fieldScope: invoiceFieldScope(user), actorId: user.id });
  }

  /** Принять счёт на склад или подтвердить прямую поставку отмеченных строк по выбранному назначению. */
  @Post('invoices/:id/receive')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.received', entityType: 'SupplyInvoice', idParam: 'id' })
  async receiveInvoice(@Param('id') id: string, @Body() dto: ReceiveInvoiceDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.invoices.assertWhole(id, scope);
    return this.invoices.receive(id, dto.requestIds, user?.id, dto, scope);
  }

  /** Оплата — денежные роли (и менеджер). */
  @Post('invoices/:id/pay')
  @HttpCode(200)
  @Roles('admin', 'director', 'accountant', 'manager')
  @AuditAction({ action: 'supply.invoice.paid', entityType: 'SupplyInvoice', idParam: 'id' })
  async payInvoice(@Param('id') id: string, @Body() _dto: LegacyPayInvoiceDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.invoices.assertWhole(id, scope);
    if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к оплатам');
    return this.invoices.pay(id, user?.id);
  }

  @Get('invoices/:id/payments')
  @Roles('admin', 'director', 'accountant', 'manager', 'user')
  async invoicePayments(@Param('id') id: string, @Query() q: Record<string, string>, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к оплатам');
    return this.invoices.listPayments(id, q, scope);
  }
  @Post('invoices/:id/undated-payment')
  @HttpCode(200) @Roles('admin', 'director', 'accountant', 'manager')
  @AuditAction({ action: 'supply.invoice.undated_confirmed', entityType: 'SupplyInvoice', idParam: 'id' })
  async confirmUndated(@Param('id') id: string, @Body() dto: UndatedInvoicePaymentDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к оплатам');
    await this.invoices.assertWhole(id, scope); return this.invoices.confirmUndatedPayment(id, dto, user?.id);
  }
  @Post('invoices/:id/undated-payment/revoke')
  @HttpCode(200) @Roles('admin', 'director', 'accountant', 'manager')
  @AuditAction({ action: 'supply.invoice.undated_revoked', entityType: 'SupplyInvoice', idParam: 'id' })
  async revokeUndated(@Param('id') id: string, @Body() dto: RevokeUndatedInvoicePaymentDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к оплатам');
    await this.invoices.assertWhole(id, scope); return this.invoices.revokeUndatedPayment(id, dto, user?.id);
  }
  @Post('invoices/:id/payments')
  @HttpCode(200)
  @Roles('admin', 'director', 'accountant', 'manager')
  @AuditAction({ action: 'supply.invoice.payment_added', entityType: 'SupplyInvoice', idParam: 'id' })
  async addInvoicePayment(@Param('id') id: string, @Body() dto: CreateInvoicePaymentDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к оплатам');
    await this.invoices.assertWhole(id, scope);
    return this.invoices.addPayment(id, dto, user?.id);
  }
  @Post('invoices/:id/payments/:paymentId/void')
  @HttpCode(200)
  @Roles('admin')
  @AuditAction({ action: 'supply.invoice.payment_voided', entityType: 'SupplyInvoice', idParam: 'id' })
  async voidInvoicePayment(@Param('id') id: string, @Param('paymentId') paymentId: string, @Body() dto: VoidInvoicePaymentDto, @Query('dryRun') dryRun: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к оплатам');
    await this.invoices.assertWhole(id, scope);
    return this.invoices.voidPayment(id, paymentId, dto, this.actorOf(user), isDry(dryRun, dto));
  }

  /** ЗЯ-1: снять оплату со счёта (сторно). `?dryRun=1` или без confirm — план с warnings[]; confirm + reason — выполнить. */
  @Post('invoices/:id/unpay')
  @HttpCode(200)
  @Roles('admin')
  @AuditAction({ action: 'supply.invoice.unpay', entityType: 'SupplyInvoice', idParam: 'id' })
  async unpayInvoice(@Param('id') id: string, @Body() dto: AdminOverrideDto, @Query('dryRun') dryRun: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.invoices.assertWhole(id, scope);
    return this.invoices.unpay(id, dto, this.actorOf(user), isDry(dryRun, dto));
  }

  @Delete('invoices/:id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.invoice.deleted', entityType: 'SupplyInvoice', idParam: 'id' })
  async removeInvoice(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.invoices.assertWhole(id, scope);
    return this.invoices.remove(id);
  }

  @AppSection('requests', 'suppliercatalog')
  @Get('supplier-items')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'supplierId', required: false }) @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  listSupplierItems(@Query() q: Record<string, string>, @StockScoped() scope: StockScope | null) {
    return this.excel.listItems(q, scope);
  }

  // ───────── Каталог поставщиков v2: просмотр/экспорт — все роли раздела; правка и импорт — admin, manager ─────────
  @AppSection('requests', 'suppliercatalog')
  @Get('catalog/items')
  @ApiBearerAuth()
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOperation({ summary: 'Страница каталога поставщиков', description: 'Выдача учитывает текущую складскую область и доступ к «Заявкам» или «Каталогу поставщиков».' })
  @ApiOkResponse({ type: SupplierCatalogPageDto })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется действующая авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к разделу или неподходящая роль' })
  @ApiQuery({ name: 'supplierId', required: false }) @ApiQuery({ name: 'categoryId', required: false }) @ApiQuery({ name: 'materialId', required: false })
  @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'unmatched', required: false, description: '1 — без связи с материалом' })
  @ApiQuery({ name: 'noPrice', required: false, description: '1 — без цены' }) @ApiQuery({ name: 'stale', required: false, description: '1 — цена старше 180 дней' })
  @ApiQuery({ name: 'view', required: false, description: 'all — ещё и материалы без предложений (kind=material); с supplierId=none — только они' })
  @ApiQuery({ name: 'sort', required: false, enum: ['name', 'price', 'priceDate', '-name', '-price', '-priceDate'],
    description: 'По умолчанию название. Пустая цена или дата остаются в конце при сортировке по цене или дате цены.' })
  @ApiQuery({ name: 'dir', required: false, enum: ['asc', 'desc'], description: 'desc или минус перед sort задаёт порядок по убыванию.' })
  @ApiQuery({ name: 'withParts', required: false,
    description: '1 или true — включить детали и сортаменты в материалы без предложений (view=all).' })
  @ApiQuery({ name: 'catalogFacets', required: false, description: '1 — счётчики каталога по всей доступной выборке' })
  @ApiQuery({ name: 'catalogFamily', required: false }) @ApiQuery({ name: 'catalogType', required: false })
  @ApiQuery({ name: 'catalogThread', required: false }) @ApiQuery({ name: 'catalogLength', required: false })
  @ApiQuery({ name: 'catalogPitch', required: false }) @ApiQuery({ name: 'catalogStandard', required: false })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 500, default: 100 } })
  catalogList(@Query() q: Record<string, string>, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.catalog.list(q, scope, canReadCatalogSize(user));
  }

  @AppSection('requests', 'suppliercatalog')
  @Get('catalog/items/:id')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOkResponse({ type: SupplierCatalogRowDto, description: 'Позиция прайса или склада в пределах доступной области.' })
  catalogItem(@Param('id') id: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.catalog.get(id, scope, canReadCatalogSize(user));
  }

  @AppSection('requests', 'suppliercatalog')
  @Get('catalog/counts')
  @Roles('admin', 'director', 'manager', 'user')
  catalogCounts(@StockScoped() scope: StockScope | null) {
    return this.catalog.counts(scope);
  }

  @AppSection('requests', 'suppliercatalog')
  @Get('catalog/template')
  @Roles('admin', 'director', 'manager', 'user')
  async catalogTemplate(@Res() res: Response) {
    res.setHeader('Content-Type', XLSX);
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('Шаблон каталога поставщика.xlsx'));
    res.send(await this.catalog.template());
  }

  @AppSection('requests', 'suppliercatalog')
  @Get('catalog/export')
  @ApiBearerAuth()
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOperation({ summary: 'Выгрузить каталог поставщиков в XLSX',
    description: 'До 20000 доступных предложений с учётом фильтров. Материалы без предложений в экспорт не включаются. Без права на денежные данные в книге нет колонок «Цена» и «Дата цены».' })
  @ApiOkResponse({
    description: 'Книга XLSX',
    headers: { 'Content-Disposition': { description: 'Вложение с UTF-8 именем «Каталог поставщиков.xlsx»', schema: { type: 'string' } } },
    content: { [XLSX]: { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется действующая авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к разделу или неподходящая роль' })
  @ApiQuery({ name: 'supplierId', required: false, description: 'ID поставщика или список через запятую. none — пустая книга.' })
  @ApiQuery({ name: 'categoryId', required: false, description: 'Категория или список через запятую с подкатегориями, none или ключ группы труб.' })
  @ApiQuery({ name: 'materialId', required: false, description: 'ID материала или список через запятую.' })
  @ApiQuery({ name: 'search', required: false, description: 'Поиск по названию, артикулу, примечанию и категории.' })
  @ApiQuery({ name: 'unmatched', required: false, description: '1 — без связи с материалом.' })
  @ApiQuery({ name: 'noPrice', required: false, description: '1 — без цены.' })
  @ApiQuery({ name: 'stale', required: false, description: '1 — с ценой старше 180 дней или без известной даты цены.' })
  @ApiQuery({ name: 'catalogFacets', required: false, description: '1 — поиск и отбор по правилам списка каталога' })
  @ApiQuery({ name: 'catalogFamily', required: false }) @ApiQuery({ name: 'catalogType', required: false })
  @ApiQuery({ name: 'catalogThread', required: false }) @ApiQuery({ name: 'catalogLength', required: false })
  @ApiQuery({ name: 'catalogPitch', required: false }) @ApiQuery({ name: 'catalogStandard', required: false })
  async catalogExport(@Query() q: Record<string, string>, @Res() res: Response, @StockScoped() scope: StockScope | null,
    @CurrentUser() user?: AuthenticatedUser) {
    res.setHeader('Content-Type', XLSX);
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('Каталог поставщиков.xlsx'));
    res.send(await this.catalog.export(q, scope, canSeeMoney(user)));
  }

  /** multipart: file; supplierId — поставщик по умолчанию (необязателен, если в файле ИНН/название). ?preview=1 — без записи. */
  @AppSection('requests', 'suppliercatalog')
  @Post('catalog/import')
  @ApiOperation({ summary: 'Загрузить прайс поставщика или проверить его без записи',
    description: 'Без права на денежные данные принимаются только строки без цены. В предпросмотре прежняя цена скрыта.' })
  @ApiOkResponse({ description: 'Предпросмотр прайса или результат загрузки' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к импорту или к загрузке цен' })
  @HttpCode(200)
  @Roles('admin', 'manager')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 }, storage: undefined }))
  @AuditAction({ action: 'supply.catalog.import', entityType: 'SupplierItem' })
  catalogImport(@StockScoped() scope: StockScope | null, @UploadedFile() file: Express.Multer.File, @Query('preview') preview: string, @Query('supplierId') qSupplier: string, @Body('supplierId') bSupplier: string, @CurrentUser() user?: AuthenticatedUser) {
    noScoped(scope);
    if (!file?.buffer) throw new BadRequestException('Файл не передан');
    const supplierId = qSupplier || bSupplier || undefined;
    const money = canSeeMoney(user);
    return preview === '1' ? this.catalog.preview(file.buffer, supplierId, money) : this.catalog.apply(file.buffer, supplierId, user?.id, money);
  }

  @AppSection('requests', 'suppliercatalog')
  @Post('catalog/items')
  @Roles('admin', 'manager')
  @ApiQuery({ name: 'createOnly', required: false, description: '1 — создать предложение; при совпадении ключа 409' })
  catalogCreate(@Body() dto: CatalogItemDto, @StockScoped() scope: StockScope | null, @Query('createOnly') createOnly?: string, @CurrentUser() user?: AuthenticatedUser) {
    if (createOnly !== '1') noScoped(scope);
    this.assertCatalogPriceWrite([dto], user);
    return createOnly === '1' ? this.catalog.createOnly(dto, scope) : this.catalog.bulk([dto]);
  }

  /** Массовая запись (скрипты наполнения): source request|stock|manual, существующие данные Excel не перетираются. */
  @AppSection('requests', 'suppliercatalog')
  @Post('catalog/bulk')
  @HttpCode(200)
  @Roles('admin', 'manager')
  catalogBulk(@Body() dto: CatalogBulkDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    noScoped(scope);
    this.assertCatalogPriceWrite(dto.items, user);
    return this.catalog.bulk(dto.items);
  }

  @AppSection('requests', 'suppliercatalog')
  @Patch('catalog/items/:id')
  @Roles('admin', 'manager')
  catalogPatch(@Param('id') id: string, @Body() dto: CatalogItemPatchDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    this.assertCatalogPriceWrite([dto], user);
    if (scope && dto.materialId !== undefined) noScoped(scope); // смена связи с позицией склада
    return this.catalog.patch(id, dto, scope);
  }

  private assertCatalogPriceWrite(items: readonly { price?: number; priceDate?: string }[], user?: AuthenticatedUser) {
    if (!canSeeMoney(user) && items.some(({ price, priceDate }) => price !== undefined || priceDate !== undefined)) {
      throw new ForbiddenException('Для изменения цены нужен доступ к деньгам');
    }
  }

  /** Добавить фото позиции каталога (photoId из POST /api/photos/upload). */
  @AppSection('requests', 'suppliercatalog')
  @Post('catalog/items/:id/photos')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.catalog.photo.added', entityType: 'SupplierItem', idParam: 'id' })
  async catalogAddPhoto(@Param('id') id: string, @Body() dto: SupplyPhotoDto, @StockScoped() scope: StockScope | null) {
    await this.catalog.assertItem(id, scope);
    return this.catalog.addPhoto(id, dto.photoId);
  }

  @AppSection('requests', 'suppliercatalog')
  @Put('catalog/items/:id/photos/:photoId/main')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.catalog.photo.main', entityType: 'SupplierItem', idParam: 'id' })
  async catalogMainPhoto(@Param('id') id: string, @Param('photoId') photoId: string, @StockScoped() scope: StockScope | null) {
    await this.catalog.assertItem(id, scope);
    return this.catalog.mainPhoto(id, photoId);
  }

  @AppSection('requests', 'suppliercatalog')
  @Delete('catalog/items/:id/photos/:photoId')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.catalog.photo.removed', entityType: 'SupplierItem', idParam: 'id' })
  async catalogRemovePhoto(@Param('id') id: string, @Param('photoId') photoId: string, @StockScoped() scope: StockScope | null) {
    await this.catalog.assertItem(id, scope);
    return this.catalog.removePhoto(id, photoId);
  }

  @AppSection('requests', 'suppliercatalog')
  @Delete('catalog/items/:id')
  @Roles('admin', 'manager')
  async catalogRemove(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.catalog.assertItem(id, scope);
    return this.catalog.remove(id);
  }

  // Список: заявки, остатки и телефонный склад (stock-mobile.js: received / ordered,paid). Метод перекрывает класс.
  @AppSection('requests', 'stock', 'stock-mobile')
  @Get('requests')
  @ApiOkResponse({ description: 'Список заявок. У строк в «Заказать» orderInWork — логическая отметка работы по карточке.' })
  @ApiQuery({ name: 'articleId', required: false, description: 'Статья с потомками; none — без статьи' })
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false, description: '≤1000, по умолчанию 1000' })
  @ApiQuery({ name: 'search', required: false, description: 'наименование, артикул, заказчик, примечание, кто подал, № счёта, № заявки, поставщик' })
  @ApiQuery({ name: 'sort', required: false, description: 'num | requestDate | title | qty | priceHint | status | requestedBy | createdAt | updatedAt | deletedAt; «-» — по убыванию (умолч. -requestDate)' })
  @ApiQuery({ name: 'status', required: false, description: 'через запятую: in_progress, requested, ordered, paid, received, cancelled' })
  @ApiQuery({ name: 'excludeBaskets', required: false, description: '1 — для status=requested исключить заявки видимых корзин' })
  @ApiQuery({ name: 'orderedBoard', required: false, description: '1 — в колонке «Заказать» исключить импорт MAX до решения сотрудника и доступные подтверждённые номерные счета MAX, кроме отмеченных «В работе»' })
  @ApiQuery({ name: 'basketOrigins', required: false, description: '1 — добавить basketOrder для заявок из переводов корзин в «Заказать» и «Оплачено»' })
  @ApiQuery({ name: 'supplierId', required: false }) @ApiQuery({ name: 'categoryId', required: false }) @ApiQuery({ name: 'materialId', required: false })
  @ApiQuery({ name: 'requestedBy', required: false }) @ApiQuery({ name: 'priority', required: false })
  @ApiQuery({ name: 'from', required: false, description: 'ГГГГ-ММ-ДД' }) @ApiQuery({ name: 'to', required: false, description: 'ГГГГ-ММ-ДД' })
  @ApiQuery({ name: 'deleted', required: false, description: '1 — только удалённые (корзина)' })
  async list(@Query() q: Record<string, string>, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (!sectionOpen(openSectionsFor(user), 'requests')) {
      return this.supply.list({ ...q, excludeBaskets: undefined, basketOrigins: undefined }, scope, user?.organizationId);
    }
    const canReturn = canCreateRequestCart(user) && (user?.isOwner === true || effectiveRoles(user?.role).includes('manager'));
    const allowAttach = canSeeMoney(user) && (user?.isOwner === true || effectiveRoles(user?.role).includes('manager'));
    const excluded = q.orderedBoard === '1' && q.status === 'ordered' && q.deleted !== '1' && user
      ? await this.imports.boardExclusions(user, scope) : [];
    return this.supply.list(q, scope, user?.organizationId, canReturn, allowAttach, canReadBasketProduct(user), excluded);
  }

  @AppSection('requests', 'stock')
  @Get('requests/product-links/:materialId')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOperation({ summary: 'Ссылки на товар из связанных заявок' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'До 100, по умолчанию 20' })
  productLinks(@Param('materialId') materialId: string, @Query() q: Record<string, string>, @StockScoped() scope: StockScope | null) {
    return this.supply.listProductLinks(materialId, q, scope);
  }

  /** «Как называется у поставщика» (МВ.2): найти наши позиции для строк из таблицы поставщика. */
  @AppSection('requests', 'stock')
  @Post('aliases/match')
  @HttpCode(200)
  @Roles('admin', 'director', 'manager', 'user')
  matchAliases(@Body() body: { supplierName?: string; lines?: Array<{ name?: string; article?: string }> }, @StockScoped() scope: StockScope | null) {
    noScoped(scope); // подбор по всем позициям склада
    return this.supply.aliases().match(body?.supplierName, (body?.lines ?? []).slice(0, 500));
  }

  /** Запомнить пары «строка поставщика → наша позиция» (после внесения заявок из таблицы). */
  @AppSection('requests', 'stock')
  @Post('aliases')
  @HttpCode(200)
  @Roles('admin', 'manager')
  rememberAliases(@Body() body: { supplierName?: string; pairs?: Array<{ extName?: string; extArticle?: string; title: string; unit?: string; categoryName?: string; article?: string }> }, @StockScoped() scope: StockScope | null) {
    noScoped(scope);
    return this.supply.aliases().remember(body?.supplierName, (body?.pairs ?? []).slice(0, 500));
  }

  /** Подсказки для формы и фильтров: поставщики, наши компании, категории, «кто подал». */
  @AppSectionFree()
  @Get('lookups')
  @Roles('admin', 'director', 'manager', 'user')
  lookups(@StockScoped() scope: StockScope | null) {
    return this.supply.lookups(scope);
  }

  /** Подсказка «уже заказывали» для формы: одна строка на название, без фото и лишних полей. */
  @AppSection('requests', 'stock')
  @Get('requests/lookup')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'limit', required: false, description: '≤500, по умолчанию 50' })
  lookup(@Query() q: Record<string, string>, @StockScoped() scope: StockScope | null) {
    return this.supply.lookup(q, scope);
  }

  /** Заявки пачкой (C036 Ш3): отметили позиции — по заявке на каждую, поставщик и цена из прошлых закупок. */
  @Post('requests/bulk')
  @UseGuards(RequestCartCreateGuard)
  @ApiOperation({ summary: 'Создать заявки из каталога при разрешении requestCartCreate и доступе к разделу «Заявки»' })
  @AuditAction({ action: 'supply.request.created', entityType: 'SupplyRequest' })
  createBulk(@Body() dto: SupplyBulkDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.supply.createBulk(dto, scope, user?.id);
  }

  @Get('requests/:id')
  @Roles('admin', 'director', 'manager', 'user')
  get(@Param('id') id: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    const allowAttach = canSeeMoney(user) && (user?.isOwner === true || effectiveRoles(user?.role).includes('manager'));
    return this.supply.get(id, scope, allowAttach);
  }

  /** C262: новая заявка. Флаг `c262.supply.requests.api` выключен — 409, маршрут остаётся. */
  @Post('requests')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.request.created', entityType: 'SupplyRequest' })
  async create(@Body() dto: CreateSupplyRequestDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (dto.documentLine) {
      if (!canSeeMoney(user)) throw new ForbiddenException('Нет доступа к суммам счетов');
      return this.supply.createDocumentLine(dto, user?.id, scope);
    }
    if (dto.payerCompanyId !== undefined) throw new BadRequestException('payerCompanyId относится к строке документа');
    await this.supply.assertNew(dto, scope);
    return this.supply.create(dto, user?.id, scope, undefined, sectionOpen(openSectionsFor(user), 'stock'));
  }

  @Patch('requests/order-in-work')
  @ApiBearerAuth()
  @Roles('admin', 'manager')
  @ApiOperation({ summary: 'Установить отметку «В работе» в колонке «Заказать»' })
  @ApiBody({ schema: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['invoiceId', 'orderInWork'], properties: {
      invoiceId: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' }, orderInWork: { type: 'boolean' },
    } },
    { type: 'object', additionalProperties: false, required: ['requestIds', 'orderInWork'], properties: {
      requestIds: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' } },
      orderInWork: { type: 'boolean' },
    } },
  ] } })
  @ApiOkResponse({ type: OrderInWorkResultDto })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto })
  @ApiConflictResponse({ type: HttpErrorResponseDto })
  orderInWork(@Body() dto: OrderInWorkDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.supply.setOrderInWork(dto, scope, user);
  }

  /** C262: правка карточки. Флаг выключен — 409. Приход этим маршрутом не ставится. */
  @Patch('requests/:id')
  @ApiBearerAuth()
  @Roles('admin', 'manager')
  @ApiOperation({ summary: 'Править заявку', description: 'При переданном expectedQty сервер сравнивает прочитанное количество несвязанной заявки с текущим. '
    + 'null означает пустое количество. Новое qty передаётся числом. Прежняя правка без expectedQty сохраняется.' })
  @ApiOkResponse({ type: SupplyRequestPatchResultDto, description: 'Обновлённая заявка.' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Недопустимый ID или данные правки. С expectedQty требуется числовое неотрицательное qty.' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется действующая авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет права на правку или доступа к заявке либо её новой складской позиции' })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto, description: 'Заявка не найдена' })
  @ApiConflictResponse({
    description: 'Заявка изменилась после чтения (код STALE). Возможен отдельный 409 без этого кода, например при выключенной правке через API.',
    content: {
      'application/json': {
        schema: { $ref: getSchemaPath(HttpErrorResponseDto) },
        examples: { stale: { value: { statusCode: 409, code: 'STALE', method: 'PATCH',
          timestamp: '2026-01-01T10:00:00.000Z', path: '/api/supply/requests/000000000000000000000000',
          message: 'Заявку уже изменили — обновите и повторите' } } },
      },
    },
  })
  @AuditAction({ action: 'supply.request.updated', entityType: 'SupplyRequest', idParam: 'id' })
  async update(@Param('id') id: string, @Body() dto: PatchSupplyRequestDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.supply.assertRequest(id, scope);
    if (dto.materialId || dto.categoryId || dto.categoryName) await this.supply.assertNew(dto, scope);
    const actor = { id: user?.id, role: user?.role, isOwner: user?.isOwner, username: user?.username };
    const { expectedQty, ...patch } = dto;
    if (expectedQty !== undefined) return this.supply.update(id, patch, actor, { expectedQty, scope });
    // карточка шлёт все поля разом: неизменённые сумма/количество/компания строки счёта — не финансовая правка
    let body = await this.supply.dropUnchanged(id, patch);
    // ЗЯ-1 п.3: сумма и количество строки счёта у администратора идут в правку строки счёта (пересчёт amount, журнал)
    // менеджер — та же правка строки счёта до приёмки (решение Б 2026-11-06), без причины
    if ((body.priceHint !== undefined || body.qty !== undefined) && (await this.invoices.adminEditLine(id, body, actor))) {
      const { priceHint: _p, qty: _q, ...rest } = body; // eslint-disable-line @typescript-eslint/no-unused-vars
      body = rest;
      if (!Object.keys(rest).some((k) => k !== 'reason')) return this.supply.get(id);
    }
    return this.supply.update(id, body, actor);
  }

  @Patch('requests/:id/restore-note')
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @ApiOperation({ summary: 'Заменить примечание заявки, если оно совпадает с открытой карточкой' })
  @ApiConflictResponse({ description: 'Примечание уже изменилось, операция не меняет его значение или флаг C262 выключен' })
  async restoreNote(@Param('id') id: string, @Body() dto: RestoreSupplyRequestNoteDto, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser, @Ip() ip: string) {
    await this.supply.assertRequest(id, scope);
    return this.supply.restoreText(id, 'notes', dto, scope, { userId: user.id, userName: user.username, ipAddress: ip });
  }

  @Patch('requests/:id/restore-delivery-note')
  @Roles('admin', 'manager')
  @OwnerIdempotency()
  @ApiOperation({ summary: 'Заменить текст поля «Доставка», если он совпадает с открытой карточкой' })
  @ApiConflictResponse({ description: 'Текст доставки уже изменился, операция не меняет его значение или флаг C262 выключен' })
  async restoreDeliveryNote(@Param('id') id: string, @Body() dto: RestoreSupplyRequestDeliveryNoteDto, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser, @Ip() ip: string) {
    await this.supply.assertRequest(id, scope);
    return this.supply.restoreText(id, 'deliveryNote', dto, scope, { userId: user.id, userName: user.username, ipAddress: ip });
  }

  /** C262: в корзину. Флаг выключен — 409, маршрут остаётся. */
  @Delete('requests/:id')
  @UseGuards(ConfirmTokenGuard)
  @Roles('admin')
  @ApiOperation({ summary: 'Перенести заявку в корзину (администратор)' })
  @AuditAction({ action: 'supply.request.deleted', entityType: 'SupplyRequest', idParam: 'id' })
  async remove(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.supply.assertRequest(id, scope);
    return this.supply.remove(id);
  }

  /** Вернуть из корзины. */
  @Post('requests/:id/restore')
  @UseGuards(ConfirmTokenGuard)
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.request.restored', entityType: 'SupplyRequest', idParam: 'id' })
  async restore(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.supply.assertRequest(id, scope);
    return this.supply.restore(id);
  }

  /** Добавить фото: photoId из POST /api/photos/upload (перетаскивание / вставка / файл). */
  @Post('requests/:id/photos')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.request.photo.added', entityType: 'SupplyRequest', idParam: 'id' })
  async addPhoto(@Param('id') id: string, @Body() dto: SupplyPhotoDto, @StockScoped() scope: StockScope | null) {
    await this.supply.assertRequest(id, scope);
    return this.supply.addPhoto(id, dto.photoId);
  }

  @Put('requests/:id/photos/:photoId/main')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.request.photo.main', entityType: 'SupplyRequest', idParam: 'id' })
  async mainPhoto(@Param('id') id: string, @Param('photoId') photoId: string, @StockScoped() scope: StockScope | null) {
    await this.supply.assertRequest(id, scope);
    return this.supply.mainPhoto(id, photoId);
  }

  /** Убрать фото из заявки (сам файл остаётся в фотохранилище). */
  @Delete('requests/:id/photos/:photoId')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'supply.request.photo.removed', entityType: 'SupplyRequest', idParam: 'id' })
  async removePhoto(@Param('id') id: string, @Param('photoId') photoId: string, @StockScoped() scope: StockScope | null) {
    await this.supply.assertRequest(id, scope);
    return this.supply.removePhoto(id, photoId);
  }

  /** Оприходовать на склад: приход + статус «Получено». C265: флаг `c265.supply.receive.api` выключен — 409. Карточка заявки — флаг C262. */
  @AppSection('requests', 'stock', 'stock-mobile')
  @Post('requests/:id/receive')
  @HttpCode(200)
  @Roles('admin', 'manager', 'user')
  @UseGuards(SupplyReceiveAccessGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Принять заявку на склад или оформить прямую поставку',
    description: 'Для admin, manager и user с доступом к заявке и одному из разделов «Заявки», «Склад» или «Мобильный склад». '
      + 'При полной складской приёмке заявки без счёта повтор с тем же clientUid, автором и данными возвращает текущую карточку без повторного движения и события. '
      + 'При изменённой команде, другом авторе или старом ключе без подтверждения операции сервер возвращает 409. Частичная, прямая и счётная приёмки имеют свои правила.',
  })
  @ApiHeader({
    name: 'Idempotency-Key', required: false, schema: { type: 'string' },
    description: 'Общий кеш успешного ответа. До использования кеша проверяются доступность приёмки и текущий доступ к заявке. '
      + 'Изменение данных с тем же ключом при сохранённом ответе даёт 409 IDEMPOTENCY_KEY_REUSED. '
      + 'До фиксации успешного ответа кеш не гарантирует одиночное выполнение конкурирующих запросов.',
  })
  @ApiOkResponse({
    description: 'Карточка заявки после приёмки или ответ на допустимый повтор. Прежний HTTP-ключ может вернуть сохранённый ответ.',
    schema: {
      type: 'object',
      required: ['id', 'status'],
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['in_progress', 'requested', 'ordered', 'received', 'cancelled'] },
        qty: { type: 'number', nullable: true },
        receivedQty: { type: 'number', nullable: true },
        receivedTo: { type: 'string', enum: ['stock', 'direct'], nullable: true },
        materialId: { type: 'string', nullable: true },
      },
    },
  })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Некорректные данные или заявку нельзя принять, например она отменена' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет права на операцию или доступа к заявке' })
  @ApiNotFoundResponse({ type: HttpErrorResponseDto, description: 'Заявка или складская позиция не найдены' })
  @ApiConflictResponse({ type: HttpErrorResponseDto, description: 'Приёмка отключена, заявка или материал изменились, прежний приход нельзя подтвердить или ключ уже использован для другой команды' })
  async receive(@Param('id') id: string, @Body() dto: SupplyReceiveDto, @StockScoped() scope: StockScope | null, @CurrentUser() user: AuthenticatedUser, @Ip() ipAddress: string) {
    await this.supply.assertRequest(id, scope);
    return this.supply.receive(id, dto, user.id, scope, { userId: user.id, userName: user.username, ipAddress });
  }

  /** ЗЯ-1: откатить приёмку. C265: флаг прихода выключен — 409, в том числе план без записи. `?dryRun=1` или без confirm — план; confirm + reason — выполнить. */
  @Post('requests/:id/rollback-receipt')
  @HttpCode(200)
  @Roles('admin')
  @AuditAction({ action: 'supply.request.receipt_rollback', entityType: 'SupplyRequest', idParam: 'id' })
  async rollbackReceipt(@Param('id') id: string, @Body() dto: AdminOverrideDto, @Query('dryRun') dryRun: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.supply.assertRequest(id, scope);
    return this.supply.rollbackReceipt(id, dto, this.actorOf(user), isDry(dryRun, dto));
  }

  private actorOf(user?: AuthenticatedUser) { return { id: user?.id, role: user?.role, isOwner: user?.isOwner, username: user?.username }; }

  /**
   * СКЕ-2: загрузить Excel-прайс поставщика.
   * ?preview=1 → разбор без сохранения (предпросмотр строк).
   * Без preview → создать заявки + upsert supplieritems.
   */
  @Post('suppliers/:id/excel')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 }, storage: undefined }))
  async importExcel(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Query('preview') preview: string,
    @StockScoped() scope: StockScope | null,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    noScoped(scope);
    if (!file?.buffer) throw new Error('Файл не передан');
    if (preview === '1') return this.excel.preview(file.buffer, id);
    return this.excel.apply(file.buffer, id, user?.id);
  }
}
