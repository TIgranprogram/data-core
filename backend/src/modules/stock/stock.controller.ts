import { Types } from 'mongoose';
import { MoneyMaskInterceptor } from '../../common/interceptors/money-mask.interceptor';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { Throttle } from '@nestjs/throttler';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { ConfirmTokenGuard } from '../../common/guards/confirm-token.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { canSeeMoney } from '../../common/roles-hierarchy';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { CreateWarehouseDto, PatchWarehouseDto, StockCorrectDto, StockBatchDto, StockCompositionAcceptDto, StockIssueDto, StockIssueOrderDto, StockItemDto, StockOffcutDto, StockMoveDto, StockPhotoDto, StockReservationUpdateDto, StockReserveListDto, StockSpecApplyDto, StockSpecPreviewDto } from './dto';
import { StockScoped } from '../../common/decorators/stock-scoped.decorator';
import { HttpErrorResponseDto } from '../../common/dto/http-error-response.dto';
import { narrowToZone, type StockScope } from '../../common/stock-scope';
import { StockZonesService } from '../stock-zones/stock-zones.service';
import { StockCoordinateDto } from './stock-coordinate.dto';
import { StockService } from './stock.service';
import { StockItemReservationsDto } from './stock-item-reservations.dto';
import { StockItemsPageDto, StockItemsRowDto, StockLookupResultDto } from './stock-search-response.dto';
import { ITEM_SORT } from './stock.types';

const NO_ACTIVE_WAREHOUSE = { type: HttpErrorResponseDto, description: 'STOCK_DEFAULT_REQUIRED — нет действующего склада, а запись сейчас недоступна на этой площадке' };

/**
 * Склад на общих коллекциях CRM (materials + storageitems + stockmovements + reservations).
 * Роли — как в CRM kppdf: читать могут все, карточку и справочник меняют admin и manager.
 * Выдача, приход и пересчёт пакетом (`POST /stock/batch`) — также наблюдатель (`user`): кладовщик на телефоне.
 */
@ApiTags('Склад')
@AppSection('stock')
@UseInterceptors(MoneyMaskInterceptor)
@Controller('stock')
export class StockController {
  constructor(private readonly stock: StockService, private readonly zones: StockZonesService) {}

  @Get('items/:id/reservations')
  @Roles('admin', 'director', 'manager', 'user')
  itemReservations(@Param('id') id: string, @Query() q: StockItemReservationsDto, @StockScoped() scope: StockScope | null) {
    return this.stock.itemReservations(id, q, scope);
  }

  @Get('warehouses')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiConflictResponse(NO_ACTIVE_WAREHOUSE)
  warehouses() {
    return this.stock.listWarehouses();
  }

  /** C260: новый склад. Флаг `c260.warehouses.api` выключен — 409, маршрут остаётся. */
  @Post('warehouses')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.warehouse.created', entityType: 'Warehouse' })
  createWarehouse(@Body() dto: CreateWarehouseDto) {
    return this.stock.createWarehouse(dto);
  }

  /** C260: правка известных полей (`$set`). Один склад по умолчанию. */
  @Patch('warehouses/:id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.warehouse.updated', entityType: 'Warehouse', idParam: 'id' })
  patchWarehouse(@Param('id') id: string, @Body() dto: PatchWarehouseDto) {
    return this.stock.patchWarehouse(id, dto);
  }

  /** C260: снятие с учёта (`deletedAt`), не путать с зонами `/stock/zones`. */
  @Delete('warehouses/:id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.warehouse.deleted', entityType: 'Warehouse', idParam: 'id' })
  removeWarehouse(@Param('id') id: string) {
    return this.stock.removeWarehouse(id);
  }

  /** Склады (зоны доступа), доступные пользователю: `{items:[{id,name,isDefault,order}]}` — для переключателя склада (один — скрыть). Остальные списки принимают `zoneId`. */
  @Get('zones')
  @Roles('admin', 'director', 'manager', 'user')
  zoneList(@CurrentUser() user?: AuthenticatedUser) {
    return this.zones.forUser(user);
  }

  /** Позиции склада по умолчанию: материал + остаток / бронь / свободно; counts — для чипов «к закупке / нет / в брони». */
  @Get('items')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Номенклатура и остатки склада',
    description: 'Доступен admin, director, manager и user с разделом «Склад». quantity и reservedQty — суммы живых ячеек в физическом складе по умолчанию. '
      + 'zoneId ограничивает доступную номенклатуру. countMode=single означает 0 или 1 ячейку, multiple — больше одной. '
      + 'При multiple общий пересчёт count/batch(count) возвращает 409 без изменения остатков.',
  })
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOkResponse({ type: StockItemsPageDto, description: 'Страница позиций, счётчики и признаки каталога, если они запрошены' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Недопустимое наличие или поле сортировки либо неизвестная складская зона для пользователя без ограничений' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется действующая авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к разделу, роли или зоне склада' })
  @ApiConflictResponse(NO_ACTIVE_WAREHOUSE)
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 10000, default: 1000 },
    description: 'Размер страницы. Значения выше 10000 ограничиваются до 10000.' })
  @ApiQuery({ name: 'search', required: false, description: 'наименование, артикул, код, примечание' })
  @ApiQuery({ name: 'sort', required: false, schema: { type: 'string', default: 'name', enum: ITEM_SORT.flatMap(field => [field, '-' + field]) },
    description: 'Минус перед полем — по убыванию. Размеры сортируются численно до пагинации, неизвестные остаются в конце.' })
  @ApiQuery({ name: 'status', required: false, description: 'Через запятую: ok, low, none, reserved, ordered (есть открытые заявки по позиции).' })
  @ApiQuery({ name: 'availability', required: false, enum: ['none', 'in'], description: 'none — физический остаток равен 0, in — больше 0, включая полностью забронированное. Без параметра ограничение по наличию не применяется. При catalogFacets=1 counts учитывает наличие и признаки каталога до отбора по status. Без catalogFacets=1 counts рассчитывается до этих ограничений.' })
  @ApiQuery({ name: 'priority', required: false, description: '1 — «заканчивается» и «в брони» сверху' })
  @ApiQuery({ name: 'grade', required: false, description: 'марка стали' }) @ApiQuery({ name: 'section', required: false, description: 'сортамент / сечение' }) @ApiQuery({ name: 'thickness', required: false, description: 'толщина, мм' })
  @ApiQuery({ name: 'noGrade', required: false, description: 'Непустое значение, обычно 1 — только позиции без марки. Учитывается при отсутствии grade.' })
  @ApiQuery({ name: 'pipeLength', required: false, schema: { type: 'number', exclusiveMinimum: true, minimum: 0 }, description: 'Точная длина трубы в мм.' })
  @ApiQuery({ name: 'wash', required: false, enum: ['0', '1'], description: '0 — немытая, 1 — мытая. Без параметра фильтр не применяется.' })
  @ApiQuery({ name: 'categoryId', required: false, description: 'Один ID категории или список через запятую.' }) @ApiQuery({ name: 'deleted', required: false, description: '1 или true — корзина' })
  @ApiQuery({ name: 'zoneId', required: false, description: 'склад из GET /stock/zones; чужой — 403' })
  @ApiQuery({ name: 'held', required: false, description: '1 — только закупаемые позиции с положительным физическим остатком, включая полностью забронированные' })
  @ApiQuery({ name: 'withParts', required: false, description: '0 — исключить детали и сортаменты, сохранив позиции с нулевым остатком' })
  @ApiQuery({ name: 'ids', required: false, description: 'только эти позиции (id через запятую, ≤ 2000) — кнопки-признаки «Остатков» передают точный набор' })
  @ApiQuery({ name: 'catalogFacets', required: false, enum: ['1'], description: '1 — признаки номенклатуры по всей доступной выборке до пагинации' })
  @ApiQuery({ name: 'catalogFamily', required: false, description: 'Семейство, например nut (гайки) или bolt (болты и анкеры)' })
  @ApiQuery({ name: 'catalogGrouping', required: false, enum: ['gallery'], description: 'Краткие типы для плиток и отбора из галереи. Без параметра используются полные типы каталога.' })
  @ApiQuery({ name: 'catalogType', required: false, description: 'ID типа из catalogFacets.type' })
  @ApiQuery({ name: 'catalogThread', required: false, description: 'ID резьбы из catalogFacets.thread' })
  @ApiQuery({ name: 'catalogLength', required: false, description: 'ID длины из catalogFacets.length' })
  @ApiQuery({ name: 'catalogPitch', required: false, description: 'ID шага резьбы из catalogFacets.pitch' })
  @ApiQuery({ name: 'catalogStandard', required: false, description: 'ID стандарта из catalogFacets.standard' })
  @ApiQuery({ name: 'catalogWheelKind', required: false, description: 'ID вида круга или диска из catalogFacets.wheelKind' })
  @ApiQuery({ name: 'catalogOuterDiameter', required: false, description: 'ID наружного диаметра в мм из catalogFacets.outerDiameter' })
  @ApiQuery({ name: 'catalogWheelThickness', required: false, description: 'ID толщины в мм из catalogFacets.wheelThickness' })
  @ApiQuery({ name: 'catalogBore', required: false, description: 'ID посадочного диаметра в мм из catalogFacets.bore' })
  @ApiQuery({ name: 'catalogGrit', required: false, description: 'ID зернистости из catalogFacets.grit' })
  @ApiQuery({ name: 'catalogPipe', required: false, description: 'Точный складской ключ вида трубы, сортамента и длины; длина 0 — обрезок' })
  @ApiQuery({ name: 'catalogDiameter', required: false, description: 'Диаметр в мм вне отдельных признаков для труб и листов' })
  list(@Query() q: Record<string, string>, @StockScoped() own: StockScope | null) {
    const scope = narrowToZone(own, q.zoneId);
    const ids = q.ids ? String(q.ids).split(',').map((x) => x.trim()).filter((x) => Types.ObjectId.isValid(x)).slice(0, 2000) : null;
    const base = { ...q, ...(ids ? { materialIds: ids.map((x) => new Types.ObjectId(x)) } : {}) };
    return this.stock.listItems(base, scope);
  }

  /** SK-8d: короткий список позиций для выбора из «Заявок» и «Продукции» (без фото, броней, заявок) — `{items}`. */
  @AppSection('stock', 'requests', 'products')
  @Get('lookup')
  @ApiBearerAuth()
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOperation({ summary: 'Короткий складской список для подбора',
    description: 'Доступен admin, director, manager и user с одним из разделов «Склад», «Заявки» или «Продукция». '
      + 'catalog=1 расширяет проекцию только при доступе к «Заявкам». Складские ограничения действуют в обоих режимах.' })
  @ApiOkResponse({ type: StockLookupResultDto, description: 'Массив доступных позиций. Поля витрины возвращаются только в расширенном режиме.' })
  @ApiBadRequestResponse({ type: HttpErrorResponseDto, description: 'Неизвестная зона склада для пользователя без ограничений' })
  @ApiUnauthorizedResponse({ type: HttpErrorResponseDto, description: 'Требуется действующая авторизация' })
  @ApiForbiddenResponse({ type: HttpErrorResponseDto, description: 'Нет доступа к разделу, роли или зоне склада' })
  @ApiConflictResponse(NO_ACTIVE_WAREHOUSE)
  @ApiQuery({ name: 'zoneId', required: false, description: 'ID доступной зоны из GET /stock/zones.' })
  @ApiQuery({ name: 'catalog', required: false, enum: ['1'], description: '1 — витрина с типом, сортаментом, маркой, размерами, стандартом, сведениями о закупке и фото.' })
  lookup(@Query('zoneId') zoneId: string | undefined, @StockScoped() own: StockScope | null, @Query('catalog') catalog?: string, @CurrentUser() user?: AuthenticatedUser) {
    const withPurchases = catalog === '1' && sectionOpen(openSectionsFor(user), 'requests');
    return this.stock.lookup(narrowToZone(own, zoneId), withPurchases);
  }

  /** Сводка по категориям: позиций всего / к закупке / нет на складе. */
  @Get('categories')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiConflictResponse(NO_ACTIVE_WAREHOUSE)
  @ApiQuery({ name: 'zoneId', required: false, description: 'склад из GET /stock/zones; чужой — 403' })
  @ApiQuery({ name: 'held', required: false, description: '1 — категории позиций с положительным физическим остатком' })
  categories(@Query('zoneId') zoneId: string | undefined, @StockScoped() own: StockScope | null, @Query('held') held?: string) {
    return this.stock.categorySummary(narrowToZone(own, zoneId), held === '1');
  }

  /** Журнал движений по всем позициям. */
  @Get('movements')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false, description: '≤500, по умолчанию 50' })
  @ApiQuery({ name: 'type', required: false, description: 'in, out, adjust (через запятую)' })
  @ApiQuery({ name: 'from', required: false }) @ApiQuery({ name: 'to', required: false }) @ApiQuery({ name: 'materialId', required: false })
  @ApiQuery({ name: 'search', required: false, description: 'наименование позиции или примечание' })
  @ApiQuery({ name: 'personId', required: false, description: 'кому выдано (persons.id)' }) @ApiQuery({ name: 'salesOrderId', required: false, description: 'под заказ (через запятую)' })
  @ApiQuery({ name: 'sort', required: false, description: 'date | qty | type | createdAt (умолч. -date)' })
  movements(@Query() q: Record<string, string>, @StockScoped() own: StockScope | null) {
    return this.stock.listMovements(q, narrowToZone(own, q.zoneId));
  }

  /** Исправить списание (СМ.5): отмена + новое списание. C263: флаг `c263.stock.move.api` выключен — 409. */
  @Post('movements/:id/correct')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.movement.corrected', entityType: 'StockMovement', idParam: 'id' })
  async correctMovement(@Param('id') id: string, @Body() dto: StockCorrectDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (scope) await this.stock.assertInScope([await this.stock.movementMaterialId(id)], scope);
    return this.stock.correctMovement(id, dto.qty, user?.id);
  }

  /** Отменить движение: обратное, исходное помечается отменённым. C263: флаг выключен — 409, маршрут остаётся. */
  @Post('movements/:id/cancel')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.movement.cancelled', entityType: 'StockMovement', idParam: 'id' })
  async cancelMovement(@Param('id') id: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    if (scope) await this.stock.assertInScope([await this.stock.movementMaterialId(id)], scope);
    return this.stock.cancelMovement(id, user?.id);
  }

  @Get('items/:id')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiOkResponse({ type: StockItemsRowDto })
  @ApiConflictResponse(NO_ACTIVE_WAREHOUSE)
  get(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    return this.stock.getItem(id, scope);
  }

  @Get('items/:id/history')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'limit', required: false, description: 'только последние N записей (1–200); total — всего записей' })
  history(@Param('id') id: string, @StockScoped() scope: StockScope | null, @Query('limit') limit?: string) {
    return this.stock.history(id, limit ? Number(limit) : undefined, scope);
  }

  /** Новая позиция (материал + строка остатка). Такое же наименование — вернётся существующая. */
  @AppSection('stock', 'requests')
  @Post('items')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.created', entityType: 'Material' })
  @ApiQuery({ name: 'zoneId', required: false, description: 'Создать новую позицию в категории выбранной доступной зоны; дубль имени — 409' })
  @ApiQuery({ name: 'createOnly', required: false, description: '1 — создать новую позицию; при совпадении имени вернуть 409' })
  create(@Body() dto: StockItemDto, @StockScoped() scope: StockScope | null, @Query('zoneId') zoneId?: string, @Query('createOnly') createOnly?: string) {
    const target = String(zoneId ?? '').trim();
    return this.stock.createItem(dto, narrowToZone(scope, target), Boolean(target) || createOnly === '1', Boolean(target));
  }

  @Post('items/from-coordinate')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.created', entityType: 'Material' })
  @ApiOperation({ summary: 'Создать материал в пустой координате рабочей сетки и ячейку с нулевым остатком' })
  @ApiQuery({ name: 'zoneId', required: true, description: 'ID доступной складской зоны' })
  @ApiConflictResponse({ description: 'STOCK_COORDINATE_EXISTS или STOCK_COORDINATE_AMBIGUOUS; details содержит доступные {materialId,name}. Пересчёт — отдельное действие.' })
  createFromCoordinate(@Body() dto: StockCoordinateDto, @StockScoped() own: StockScope | null, @Query('zoneId') zoneId?: string) {
    if (typeof zoneId !== 'string' || !zoneId.trim()) throw new BadRequestException('Выберите складскую зону.');
    const scope = narrowToZone(own, zoneId);
    if (!scope) throw new BadRequestException('Выберите складскую зону.');
    return this.stock.createFromCoordinate(dto, scope);
  }

  /**
   * C043: массовая правка отмеченных позиций «Остатков» — { ids ≤ 500, set } → { updated, failed, before }.
   * set: typeName / categoryId / categoryName / unit / materialGrade / assortment (лишние ключи игнорируются);
   * before — прежние значения для «Отменить» (PATCH /stock/items/bulk/restore).
   * Маршрут объявлен ДО `items/:id`: Express берёт первое совпадение, иначе «bulk» уйдёт в :id.
   */
  @Patch('items/bulk')
  @Roles('admin', 'manager')
  @Throttle({ short: { ttl: 60_000, limit: 30 } }) // C043: массовая операция — не чаще 30 в минуту
  @AuditAction({ action: 'stock.item.bulk', entityType: 'Material', details: (d) => ({ updated: (d as { updated?: number }).updated }) })
  async bulkUpdate(@Body() dto: { ids?: unknown; set?: Record<string, unknown> }, @StockScoped() scope: StockScope | null) {
    const ids = Array.isArray(dto.ids) ? dto.ids.map(String) : [];
    await this.stock.assertInScope(ids, scope);
    const set = dto.set ?? {};
    // перенос в чужую категорию — 403; категория по названию должна быть из раздела склада роли
    if (scope && (set.categoryId || set.categoryName)) {
      await this.stock.scopeNewItem({ categoryId: set.categoryId == null ? undefined : String(set.categoryId), categoryName: set.categoryName == null ? undefined : String(set.categoryName), name: '' }, scope);
    }
    return this.stock.bulkUpdate(dto);
  }

  /** C043: «Отменить» массовую правку позиций — { items: [{ id, set }] } → { restored }; null возвращает прежнее пустое значение. */
  @Patch('items/bulk/restore')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.bulk.restore', entityType: 'Material', details: (d) => ({ restored: (d as { restored?: number }).restored }) })
  async bulkRestore(@Body() dto: { items?: Array<{ id?: string; set?: Record<string, unknown> }> }, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope((dto.items ?? []).map((it) => String(it?.id ?? '')), scope);
    if (scope) for (const it of dto.items ?? []) { // «откат» не переносит позицию в чужую категорию
      const c = it?.set?.categoryId;
      if (c != null && c !== '') await this.stock.scopeNewItem({ categoryId: String(c), name: '' }, scope);
    }
    return this.stock.bulkRestore(dto);
  }

  @Patch('items/:id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.updated', entityType: 'Material', idParam: 'id' })
  async update(@Param('id') id: string, @Body() dto: StockItemDto, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope([id], scope);
    if (scope && (dto.categoryId || dto.categoryName)) await this.stock.scopeNewItem({ ...dto, name: dto.name ?? '' }, scope); // перенос в чужую категорию — 403
    return this.stock.updateItem(id, dto, scope);
  }

  @AppSection('stock', 'requests')
  @Post('items/:id/photos')
  @Roles('admin', 'manager')
  async photo(@Param('id') id: string, @Body() dto: StockPhotoDto, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope([id], scope);
    return this.stock.addPhoto(id, dto.photoId);
  }

  @Put('items/:id/photos/:photoId/main')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.photo.main', entityType: 'Material', idParam: 'id' })
  async mainPhoto(@Param('id') id: string, @Param('photoId') photoId: string, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope([id], scope);
    return this.stock.mainPhoto(id, photoId);
  }

  /** Убрать фото позиции (главное — следующее по списку). */
  @Delete('items/:id/photos/:photoId')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.photo.removed', entityType: 'Material', idParam: 'id' })
  async removePhoto(@Param('id') id: string, @Param('photoId') photoId: string, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope([id], scope);
    return this.stock.removePhoto(id, photoId);
  }

  /** Бронь по списку: сколько свободно, нехватку возвращает в short. C264: флаг `c264.stock.reserve.api` выключен — 409. */
  @Post('reserve-list')
  @Roles('admin', 'manager')
  @Throttle({ short: { ttl: 60_000, limit: 30 } }) // М8: массовая операция — не чаще 30 в минуту
  @AuditAction({ action: 'stock.reserve.list', entityType: 'StockMovement' })
  async reserveList(@Body() dto: StockReserveListDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.stock.assertInScope(dto.lines.map((l) => l.materialId), scope);
    return this.stock.reserveList(dto, user?.id);
  }

  /** Активные брони по названиям. */
  @Get('reservations')
  @Roles('admin', 'director', 'manager', 'user')
  reservations(@Query('zoneId') zoneId: string | undefined, @StockScoped() own: StockScope | null) {
    return this.stock.listReservations(narrowToZone(own, zoneId));
  }

  /** Карточка брони: что забронировано, сколько выдано и кому, под какой заказ, заявки на недостающее. key — batchId или id брони. */
  @Get('reservations/group/:key')
  @Roles('admin', 'director', 'manager', 'user')
  reservationDetail(@Param('key') key: string, @StockScoped() scope: StockScope | null) {
    return this.stock.reservationDetail(key, scope);
  }

  /** «Выдать по брони»: списание по броням (целиком или частично), кому выдано. */
  @Post('reservations/issue')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.reserve.issued', entityType: 'StockMovement' })
  async issueReservations(@Body() dto: StockIssueDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.stock.assertReservationsInScope({ ids: dto.lines.map((l) => l.reservationId) }, scope);
    return this.stock.issueReservations(dto, user?.id);
  }

  /** Брони заказа для «Выдать по заказу» (SK-6): активные брони, остаток на складе, «висящий» ли заказ. */
  @AppSection('stock', 'salesorders')
  @Get('reservations/order/:salesOrderId')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiConflictResponse(NO_ACTIVE_WAREHOUSE)
  reservationsByOrder(@Param('salesOrderId') salesOrderId: string, @StockScoped() scope: StockScope | null) {
    return this.stock.reservationsByOrder(salesOrderId, scope);
  }

  /** «Выдать по заказу» (SK-6): все активные брони заказа или выбранные — одной пачкой; отмена — `batch/:batchId/cancel`. */
  @Post('reservations/issue-order')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @Throttle({ short: { ttl: 60_000, limit: 30 } })
  @AuditAction({ action: 'stock.reserve.issued.order', entityType: 'StockMovement' })
  async issueOrder(@Body() dto: StockIssueOrderDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.stock.assertReservationsInScope({ ids: dto.lines?.map((l) => l.reservationId) ?? dto.reservationIds, salesOrderId: dto.salesOrderId }, scope);
    return this.stock.issueOrder(dto, user?.id);
  }

  /** Правка брони (SK-6): количество, заказ, позиция заказа, примечание — права как у создания брони. */
  @Patch('reservations/:id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.reserve.updated', entityType: 'Reservation', idParam: 'id' })
  async updateReservation(@Param('id') id: string, @Body() dto: StockReservationUpdateDto, @StockScoped() scope: StockScope | null) {
    await this.stock.assertReservationsInScope({ ids: [id] }, scope);
    return this.stock.updateReservation(id, dto);
  }

  @AppSection('stock', 'salesorders')
  @Post('reservations/:id/release')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.reserve.released', entityType: 'StockMovement' })
  async releaseReservation(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.stock.assertReservationsInScope({ ids: [id] }, scope);
    return this.stock.releaseReservation(id);
  }

  @Post('reservations/group/:batchId/release')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.reserve.group.released', entityType: 'StockMovement' })
  releaseGroup(@Param('batchId') batchId: string, @StockScoped() scope: StockScope | null) {
    return this.stock.releaseGroup(batchId, scope);
  }

  /** Спецификация из Excel, просмотр (SK-6): строки файла → позиции склада, хватает ли свободного. Ничего не пишет. */
  @AppSection('stock', 'salesorders')
  @Post('spec/preview')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @Throttle({ short: { ttl: 60_000, limit: 30 } })
  specPreview(@Body() dto: StockSpecPreviewDto, @StockScoped() scope: StockScope | null) {
    return this.stock.specPreview(dto, scope);
  }

  /** Спецификация из Excel, запись (SK-6): подтверждённые строки → брони одной пачкой; replace — снять прежнюю загрузку. */
  @AppSection('stock', 'salesorders')
  @Post('spec/apply')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @Throttle({ short: { ttl: 60_000, limit: 30 } })
  @AuditAction({ action: 'stock.spec.applied', entityType: 'StockMovement' })
  specApply(@Body() dto: StockSpecApplyDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.stock.specApply(dto, user?.id, scope);
  }

  /** Пакет: списать / принять / пересчитать (всё или ничего). C263: флаг движения выключен — 409. Кладовщик на телефоне — роль user. */
  @Post('batch')
  @Roles('admin', 'manager', 'user')
  @Throttle({ short: { ttl: 60_000, limit: 30 } }) // М8: массовая операция — не чаще 30 в минуту
  @AuditAction({ action: 'stock.batch', entityType: 'StockMovement' })
  async batch(@Body() dto: StockBatchDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.stock.assertInScope(dto.lines.map((l) => l.materialId), scope);
    return this.stock.batch(dto, user?.id);
  }

  /** Отменить пакет целиком (обратные движения; история не стирается). */
  @Post('batch/:batchId/cancel')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.batch.cancelled', entityType: 'StockMovement' })
  cancelBatch(@Param('batchId') batchId: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.stock.cancelBatch(batchId, user?.id, scope);
  }

  /** Состав изделия из выдач (SK-7): нетто выдач под позицию ÷ число изделий, разница с составом; цены — только деньговым ролям. Ничего не хранит. */
  @AppSection('stock', 'products', 'salesorders')
  @Get('composition-suggest')
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'salesOrderLineId', required: true, description: 'позиция заказа (incomes.id)' })
  compositionSuggest(@Query('salesOrderLineId') salesOrderLineId: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.stock.compositionSuggest(salesOrderLineId, canSeeMoney(user), scope);
  }

  /** Принять предложение в состав изделия (как «Изменить состав»); повтор не удваивает, строки не удаляются. */
  @AppSection('stock', 'products', 'salesorders')
  @Post('composition-suggest/accept')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.composition.accepted', entityType: 'Product' })
  compositionAccept(@Body() dto: StockCompositionAcceptDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.stock.compositionAccept(dto, canSeeMoney(user), scope);
  }

  /** Приход / списание / корректировка / бронь / снятие брони. */
  /** «Заказано» и «Поставщики / цены» позиции (ЗП.1, ЗП.5); цены — только деньги-ролям. */
  @AppSection('stock', 'requests')
  @Get('items/:id/ordered')
  @Roles('admin', 'director', 'manager', 'user')
  ordered(@Param('id') id: string, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    return this.stock.itemOrdered(id, canSeeMoney(user), scope);
  }

  /** Обрезок трубы / листа (СМ.2). C263: флаг движения выключен — 409. */
  @Post('items/:id/offcut')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.offcut', entityType: 'Material', idParam: 'id', details: (data, p) => ({ materialId: p.id, offcut: (data as { offcut?: { name?: string } })?.offcut?.name }) })
  async offcut(@Param('id') id: string, @Body() dto: StockOffcutDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.stock.assertInScope([id], scope);
    return this.stock.offcut(id, dto, user?.id);
  }

  /** C263: приход, списание, пересчёт, корректировка. Бронь на этом маршруте — флаг C264. */
  @Post('items/:id/move')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.moved', entityType: 'Material', idParam: 'id', details: (data, p) => ({ materialId: p.id, quantity: (data as { quantity?: number })?.quantity }) })
  async move(@Param('id') id: string, @Body() dto: StockMoveDto, @StockScoped() scope: StockScope | null, @CurrentUser() user?: AuthenticatedUser) {
    await this.stock.assertInScope([id], scope);
    return this.stock.move(id, dto, user?.id);
  }

  /** В корзину: только без остатка и брони (иначе 409 с объяснением). */
  @Delete('items/:id')
  @UseGuards(ConfirmTokenGuard)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.deleted', entityType: 'Material', idParam: 'id' })
  async remove(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope([id], scope);
    return this.stock.removeItem(id);
  }

  @Post('items/:id/restore')
  @UseGuards(ConfirmTokenGuard)
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'stock.item.restored', entityType: 'Material', idParam: 'id' })
  async restore(@Param('id') id: string, @StockScoped() scope: StockScope | null) {
    await this.stock.assertInScope([id], scope);
    return this.stock.restoreItem(id);
  }
}
