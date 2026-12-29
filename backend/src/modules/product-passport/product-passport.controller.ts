import { PassportSourceService } from './passport-source.service';
import { PassportImportService } from './passport-import.service';
import { PassportImportContextResponseDto, PassportImportDto, PassportImportResponseDto } from './dto/passport-import.dto';
import { PassportSourceDto, PassportSourceTicketDto, PassportCandidatesDto } from './dto/passport-source.dto';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBadRequestResponse, ApiConflictResponse, ApiConsumes, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { HA_BACKGROUND_GATE, type HaBackgroundGate } from '../../common/ha-background-gate';
import { memoryStorage } from 'multer';
import { PDF_UPLOAD_MAX_BYTES } from '../photos/image-upload.options';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { ProductPassportService } from './product-passport.service';
import { PassportPdfService } from './passport-pdf.service';
import { LOOK_MAX_BYTES, LOOK_MIME, PassportLookService } from './passport-look.service';
import { UpdatePassportLookDto } from './dto/passport-look.dto';
import { CreateProductPassportDto } from './dto/create-product-passport.dto';
import { variantOf } from './passport-variants';
import { PassportPreviewDto } from './dto/preview.dto';
import { packOf } from './print-pack';
import { OrderIssueDto } from './dto/order-issue.dto';
import { NextPassportNumberDto } from './dto/next-number.dto';
import { ReadyPassportDto } from './dto/ready-passport.dto';
import { UpdateProductPassportDto } from './dto/update-product-passport.dto';
import { PassportOrderQueryDto, PassportPresentationDto, PassportTemplateQueryDto, PatchPassportTemplateDto } from './dto/presentation.dto';
import type { PassportTemplateContent } from './passport-template.default';

const VIEW = ['admin', 'director', 'manager'] as const;
const TEMPLATE_PROJECTION = 'Шаблон и готовность паспорта. Optional defaults.exerciseInstructions={initialPosition,movement,muscles}; textSnapshot.exerciseInstructions содержит те же части и source:{kind:product,productId}. Редактируется только шаблон, существующие экземпляры автоматически не обновляются. Для краткого описания из частей defaults.simpleDescription содержит mode и partIds; вычисленный текст доступен в simpleDescriptionSource {kind:"parts",partIds,text,invalidPartIds?} и в textSnapshot.description. Для short: defaults.modules — сохранённый список, document.shortModules=true — признак его показа в книге, document.modules — порядок печати, document.moduleImageUrls — публичные ссылки по photoId. Ошибка рисунка указана в readiness.missing с ключом modules:<номер строки>. Размеры А–А: defaults.sectionDimensions — прежнее значение для CAS, document.sectionDimensions — пара {length,width,photoId} в мм для фактического рисунка или null, document.sectionDimensionsTarget — доступная цель {photoId,kind,installationTypeId} или null.';
// Работа с отдельными паспортами и заказом; общие настройки остаются EDIT.
const READ = ['admin', 'director', 'manager', 'user'] as const;
const WORK = ['admin', 'director', 'manager'] as const;
const EDIT = ['admin', 'director'] as const;
const attachment = (name: string) => `attachment; filename="passport.${name.endsWith('.zip') ? 'zip' : 'pdf'}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/**
 * Паспорта изделий (TASKS ПС): паспорт = экземпляр (номер, талон, номер изделия, дата, заказчик), модель — отдельно.
 * Работа с паспортами — менеджер и выше; общие настройки — директор и админ. Номера выдаёт сервер.
 */
@ApiTags('Паспорта изделий')
@AppSection('passports')
@Controller()
export class ProductPassportController {
  constructor(
    private readonly service: ProductPassportService,
    private readonly pdfs: PassportPdfService,
    private readonly looks: PassportLookService,
    private readonly sources: PassportSourceService,
    private readonly importer: PassportImportService,
    @Inject(HA_BACKGROUND_GATE) private readonly ha: HaBackgroundGate,
  ) {}

  private readsWithoutWrites(readOnly?: string): boolean {
    return readOnly === '1' || this.ha.isReadOnly();
  }

  @Get('products/:productId/passport-import-context')
  @ApiOkResponse({ type: PassportImportContextResponseDto })
  @Roles(...WORK)
  importContext(@Param('productId') productId: string) { return this.importer.context(productId); }

  @Post('products/:productId/passport-import')
  @ApiOkResponse({ type: PassportImportResponseDto })
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.import', entityType: 'ProductPassport' })
  importImages(@Param('productId') productId: string, @Body() dto: PassportImportDto, @CurrentUser() actor: AuthenticatedUser) { return this.importer.apply(productId, dto, actor); }

  @Get('passports/order/:orderId/lines/:incomeId/source')
  @Roles(...READ)
  source(@Param('orderId') orderId: string, @Param('incomeId') incomeId: string) { return this.sources.view(orderId, incomeId); }
  @Get('passports/order/:orderId/lines/:incomeId/source/candidates')
  @Roles(...READ)
  sourceCandidates(@Param('orderId') orderId: string, @Param('incomeId') incomeId: string, @Query() q: PassportCandidatesDto) { return this.sources.candidates(orderId, incomeId, q); }
  @Put('passports/order/:orderId/lines/:incomeId/source')
  @Roles(...WORK)
  sourceSelect(@Param('orderId') orderId: string, @Param('incomeId') incomeId: string, @Body() dto: PassportSourceDto, @CurrentUser() actor: AuthenticatedUser) { return this.sources.select(orderId, incomeId, dto, actor); }
  @Post('passports/order/:orderId/lines/:incomeId/source/download-ticket')
  @HttpCode(200)
  @Roles(...READ)
  sourceTicket(@Param('orderId') orderId: string, @Param('incomeId') incomeId: string, @Body() dto: PassportSourceTicketDto, @CurrentUser() actor: AuthenticatedUser) { return this.sources.ticket(orderId, incomeId, dto.contextToken, actor); }

  /** Совместимость с kppdf: последний паспорт изделия-модели. */
  @Get('products/:productId/passport')
  @Roles(...VIEW)
  findByProduct(@Param('productId') productId: string) {
    return this.service.findByProductId(productId);
  }

  @Post('products/:productId/passport')
  @Roles(...WORK)
  @AuditAction({ action: 'create', entityType: 'ProductPassport' })
  async createForProduct(@Param('productId') productId: string, @Body() dto: CreateProductPassportDto) {
    // совместимость с CRM kppdf: паспорт для неё — сразу с номером (черновиков CRM не знает)
    const doc = await this.service.create({ ...dto, productId });
    if (doc.status !== 'draft') return doc;
    // не хватило полей для выпуска — черновик не оставляем (проверка архитектора 2026-10-23)
    try { return await this.service.issue(String(doc._id)); } catch (e) { await this.service.discardDraft(String(doc._id)); throw e; }
  }

  /** НМ-2: дубли перед созданием — ?productId&orderNo&customer&objectName&exceptId → { items } (черновики изделия и выпущенные на тот же заказ / покупателя / адрес). */
  @Get('passports/duplicates')
  @Roles(...VIEW)
  duplicates(@Query() q: Record<string, string>) {
    return this.service.duplicates(q);
  }

  /** Очередь «Нужно сделать»: позиции с готовым проектированием и без выпущенного паспорта, по сроку отгрузки. Без денег. */
  @Get('passports/queue')
  @Roles(...VIEW)
  @ApiQuery({ name: 'due', required: false, description: 'overdue | soon | all (умолч.)' }) @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'limit', required: false })
  queue(@Query() q: Record<string, string>) {
    return this.service.queue(q);
  }

  /** ПН: следующие номера (паспорт, талон, изделие) — только показ, ничего не занимает. */
  @Get('passports/next-numbers')
  @Roles(...EDIT)
  nextNumbers() {
    return this.service.nextNumbers();
  }

  /** ПН: задать № следующего выпущенного паспорта (409, если он уже занят). */
  @Put('passports/next-number')
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.nextNumber', entityType: 'ProductPassport' })
  setNextNumber(@Body() dto: NextPassportNumberDto) {
    return this.service.setNextNumber(dto);
  }

  /** C072: последний № паспорта — общий и по каждой нашей фирме → { last, byFirm:[{ orgId, name, last|null, count }] }. */
  @Get('passports/last-numbers')
  @Roles(...VIEW)
  lastNumbers() {
    return this.service.lastNumbers();
  }

  /** C072: готовый паспорт. multipart: file (PDF) + productId, supplierOrgId, salesOrderId?, incomeId?, number?. Ответ — карточка (как GET /passports/:id). */
  @Post('passports/ready')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.ready', entityType: 'ProductPassport' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: PDF_UPLOAD_MAX_BYTES, files: 1 } }))
  createReady(@Body() dto: ReadyPassportDto, @UploadedFile() file: { buffer?: Buffer; mimetype?: string; size?: number; originalname?: string } | undefined, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.createReady(dto, file, user?.id);
  }

  @Get('passports')
  @Roles(...VIEW)
  @ApiQuery({ name: 'search', required: false, description: '№ паспорта, талон, номер изделия, наименование, артикул, заказчик, объект, № заказа' })
  @ApiQuery({ name: 'year', required: false }) @ApiQuery({ name: 'month', required: false, description: '1–12, вместе с year' })
  @ApiQuery({ name: 'category', required: false }) @ApiQuery({ name: 'supplierOrgId', required: false }) @ApiQuery({ name: 'customer', required: false })
  @ApiQuery({ name: 'noImages', required: false, description: '1 — без картинок' }) @ApiQuery({ name: 'incomplete', required: false, description: '1 — не хватает данных для выдачи' })
  @ApiQuery({ name: 'salesOrderId', required: false }) @ApiQuery({ name: 'orderNo', required: false }) @ApiQuery({ name: 'readiness', required: false, description: 'ready | notReady | rework' })
  @ApiQuery({ name: 'numberFrom', required: false, description: 'C072: № паспорта от (включительно)' }) @ApiQuery({ name: 'numberTo', required: false, description: 'C072: № паспорта до (включительно)' })
  @ApiQuery({ name: 'productId', required: false }) @ApiQuery({ name: 'deleted', required: false, description: '1 — корзина' })
  @ApiQuery({ name: 'legacy', required: false, description: '1 — только старые (перенос: source не app)' })
  @ApiQuery({ name: 'sort', required: false, description: 'passportNo | date | name | category | customerName | createdAt | updatedAt; «-» — по убыванию (умолч. -passportNo)' })
  @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  list(@Query() q: Record<string, string>) {
    return this.service.list(q);
  }

  /** Заказ → паспорта: группы { orderId, orderNo, customerName, total, ready, notReady, rework, items[] }, пагинация по заказам; «Без заказа» — последней. */
  @Get('passports/by-order')
  @Roles(...VIEW)
  @ApiQuery({ name: 'readiness', required: false, description: 'ready | notReady | rework' })
  @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false })
  byOrder(@Query() q: Record<string, string>) {
    return this.service.byOrder(q);
  }

  /** Значения для фильтров: годы, категории, поставщики, заказчики. */
  @Get('passports/facets')
  @Roles(...VIEW)
  facets(@Query() q: Record<string, unknown>) {
    // Б2: те же параметры, что у списка (category, year, month, supplierOrgId, customer, status, legacy) — числа при уже выбранном
    return this.service.facets(q);
  }

  /** Готовые тексты для «Описания»: материалы, установка, назначение — варианты с категориями (ПС.5). */
  @AppSection('passports', 'products')
  @Get('passports/phrases')
  @Roles(...VIEW)
  phrases() {
    return this.service.phrases();
  }

  /** Воронка текстов (ПВ): дерево «раздел → варианты → подварианты → текст», видимое категории (?category=TRN; без неё — всё). */
  @AppSection('passports', 'products')
  @Get('passports/funnel')
  @Roles(...VIEW)
  @ApiQuery({ name: 'category', required: false, description: 'Код типа паспорта: TRN, WRK, BLG, DIO, DSP' })
  @ApiQuery({ name: 'group', required: false, description: 'C028: id группы изделий' })
  @ApiQuery({ name: 'f', required: false, description: 'C028: id значений признаков через запятую; none:<id или код признака> — изделия без значения' })
  @ApiQuery({ name: 'q', required: false, description: 'C028: поиск по всем изделиям (название, артикул); шаги не сужают' })
  @ApiQuery({ name: 'productId', required: false, description: 'Изделие: тексты, привязанные к чужим признакам и группам, не приходят' })
  async funnel(@Query() q: Record<string, string>) {
    // тексты воронки ({ sections }) — как раньше; шаги создания паспорта ({ category, steps, products }) добавлены рядом (C028)
    if (q.presentationVersion !== undefined && q.presentationVersion !== '1') throw new BadRequestException('Неизвестная версия паспорта');
    return { ...(await this.service.funnel(q.category, q.productId, q.presentationVersion === '1' ? variantOf(q.variant) : undefined)), ...(await this.service.productFunnel(q)) };
  }

  /** C028: чего не хватает изделию для паспорта — { category, missing[] }, только пустое. */
  @AppSection('products', 'passports')
  @Get('showcase/:id/passport-gaps')
  @Roles('admin', 'director', 'manager', 'user')
  async passportGaps(@Param('id') id: string, @Query('presentationVersion') version?: string, @Query('variant') variant?: string) {
    if (version !== undefined) {
      if (version !== '1' || (variant !== undefined && variant !== 'short' && variant !== 'full')) throw new BadRequestException('Неизвестная версия или вариант паспорта');
      const template = await this.service.passportTemplate(id, variant);
      return this.service.presentationGaps(template);
    }
    return this.service.gaps(id);
  }

  @AppSection('products', 'passports')
  @Get('showcase/:id/passport-template')
  @Roles(...WORK)
  @ApiOkResponse({ description: TEMPLATE_PROJECTION })
  passportTemplate(@Param('id') id: string, @Query() query: PassportTemplateQueryDto) {
    return this.service.passportTemplate(id, query.variant);
  }

  @AppSection('products', 'passports')
  @Patch('showcase/:id/passport-template')
  @Roles(...WORK)
  @ApiOkResponse({ description: TEMPLATE_PROJECTION })
  @ApiBadRequestResponse({ description: 'Недопустимое поле или значение шаблона, включая неверную строку модуля.' })
  @ApiConflictResponse({ description: 'Шаблон изменился после чтения исходного значения.' })
  @AuditAction({ action: 'showcase.passportDefaults', entityType: 'Product', idParam: 'id' })
  updatePassportTemplate(@Param('id') id: string, @Query() query: PassportTemplateQueryDto, @Body() dto: PatchPassportTemplateDto) {
    return this.service.savePassportTemplate(id, dto.changes, dto.expected, query.variant);
  }

  /** C114 J: «заполнено N из M» и очередь «что заполнить первым» по весу пунктов — { done, total, items[], scope }. */
  @AppSection('products', 'passports')
  @Get('showcase/:id/fill-queue')
  @Roles('admin', 'director', 'manager', 'user')
  fillQueue(@Param('id') id: string) {
    return this.service.fillQueue(id);
  }

  /** C114 D-S: чего не хватает техописанию — { ready, missing[{key,label,required,weight,opens}] }. */
  @AppSection('products', 'passports')
  @Get('showcase/:id/techsheet-gaps')
  @Roles('admin', 'director', 'manager', 'user')
  techsheetGaps(@Param('id') id: string) {
    return this.service.techsheetGaps(id);
  }

  /** C114: подсказки техописания — похожие изделия группы с таблицей материалов, частые фразы назначения и монтажа. */
  @AppSection('products', 'passports')
  @Get('showcase/:id/techsheet-analogs')
  @Roles('admin', 'director', 'manager', 'user')
  techsheetAnalogs(@Param('id') id: string) {
    return this.service.techsheetAnalogs(id);
  }

  /** Модели (артикул + наименование) с фото и полями — выбор модели при создании паспорта. */
  @Get('passports/models')
  @Roles(...VIEW)
  models() {
    return this.service.models();
  }

  /** «Шаблон паспорта» — типовые разделы 3–7 и таблицы (действующая версия). */
  @Get('passports/template')
  @Roles(...VIEW)
  @ApiQuery({ name: 'category', required: false, enum: ['ALL', 'DIO', 'DSP', 'TRN', 'WRK', 'BLG'], description: 'Категория блока текста; нет версии категории — «Для всех»' })
  template(@Query('category') category?: string) {
    return this.service.template(category);
  }

  @Put('passports/template')
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.template.updated', entityType: 'PassportTemplate' })
  saveTemplate(@Body() body: Partial<PassportTemplateContent> & { category?: string; materialsSpec?: unknown },@CurrentUser() user?: AuthenticatedUser) {
    return this.service.saveTemplate(body, user?.id);
  }

  /**
   * «Разделы и тексты» v2 (БЗ-6 Э2d): общая часть «Для всех» (из кода, только чтение) + версия категории
   * (source: 'db' — из базы, 'code' — тексты категории из кода, версии в базе ещё нет) + дерево с пометками
   * «общий / категории / заменяет общий».
   */
  @Get('passports/texts')
  @Roles(...VIEW)
  @ApiQuery({ name: 'category', required: true, enum: ['DIO', 'DSP', 'TRN', 'WRK', 'BLG'] })
  @ApiQuery({ name: 'productId', required: false, description: 'C028: изделие — в phrases фразы по его признакам идут первыми (byFacet)' })
  texts(@Query('category') category?: string, @Query('productId') productId?: string) {
    return this.service.texts(category, productId);
  }

  /** Массовое изменение выбранных паспортов (БЗ-9): { ids, set, arrays?: { elements|materialIds: add|replace }, rebuildText? } → { updated, failed, before }. */
  @Post('passports/bulk')
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.bulk', entityType: 'ProductPassport', details: (d) => ({ updated: (d as { updated?: number }).updated }) })
  bulk(@Body() body: { ids?: unknown; set?: Record<string, unknown>; arrays?: Record<string, string>; rebuildText?: boolean }) {
    return this.service.bulk(body ?? {});
  }

  /** «Отменить» массовое изменение: { items: [{ id, set }] } (before из ответа bulk). */
  @Post('passports/bulk/restore')
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.bulk.restore', entityType: 'ProductPassport' })
  bulkRestore(@Body() body: { items?: Array<{ id?: string; set?: Record<string, unknown> }> }) {
    return this.service.bulkRestore(body ?? {});
  }

  /** Черновик формы: чего не хватает для выпуска ({missing:[{label,key}], requiredImages}) — ничего не пишет (ФП). */
  @Post('passports/check')
  @AppSection('products', 'passports')
  @HttpCode(200)
  @Roles(...WORK)
  check(@Body() body: Record<string, unknown>) {
    return this.service.check(body ?? {});
  }

  /** Предпросмотр собранного текста категории без сохранения: { category, own?: sections } (own нет — сохранённая версия). */
  @Post('passports/texts/preview')
  @HttpCode(200)
  @Roles(...VIEW)
  textsPreview(@Body() body: { category?: string; own?: PassportTemplateContent['sections'] | null }) {
    return this.service.textsPreview(body);
  }

  /** Новая версия текстов категории (как PUT /passports/template, но «Для всех» — 400: общая часть v2 в коде). */
  @Put('passports/texts')
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.template.updated', entityType: 'PassportTemplate' })
  saveTexts(@Body() body: { category?: string; sections?: PassportTemplateContent['sections'] }, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.saveTexts(body, user?.id);
  }

  /** Пакет PDF по фильтру списка (до 200): ?stamp=1 — с печатью и подписью; ?mode=print — 2 стр. на A4. */
  @Get('passports/zip')
  @Roles(...EDIT)
  @ApiQuery({ name: 'readOnly', required: false, description: '1 — выгрузка без записи снимков и отметок скачивания' })
  async zip(@Query() q: Record<string, string>, @Res({ passthrough: true }) res: Response) {
    const buf = await this.pdfs.zip(q, { stamp: q.stamp === '1', mode: q.mode === 'print' ? 'print' : 'pages', ...(this.readsWithoutWrites(q.readOnly) ? { readOnly: true } : {}) });
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': attachment(`Паспорта_${new Date().toISOString().slice(0, 10)}.zip`) });
    return new StreamableFile(buf);
  }

  /** C060: тексты разделов воронки изделия с его правками — { category, items:[{ id, section, name, variant, text, own, off, canOff, original? }] }. */
  @AppSection('passports', 'products')
  @Get('passports/product-texts')
  @Roles(...VIEW)
  @ApiQuery({ name: 'productId', required: true, description: 'Изделие' })
  productTexts(@Query('productId') productId: string) {
    return this.service.productTexts(String(productId ?? ''));
  }

  /** Предпросмотр PDF по изделию без выпуска: обычно «ЧЕРНОВИК», с reviewOrgId — для согласования без номера, в базу ничего не пишется. Нет категории у изделия — 400. */
  @Post('passports/preview')
  @AppSection('products', 'passports')
  @Roles(...WORK)
  async preview(@Body() dto: PassportPreviewDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.pdfs.preview(dto.productId, { mode: dto.mode, mono: dto.bw, variant: dto.variant, pack: dto.pack, presentationVersion: dto.presentationVersion, reviewOrgId: dto.reviewOrgId });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': attachment(r.filename) });
    return new StreamableFile(r.buf);
  }

  /** ПНЗ: план по заказу — позиции { state, missing[] } + счётчики; C075: firm и firmChoices. supplierOrgId — выбранная фирма, ещё не в заказе. */
  @Get('passports/order/:orderId/plan')
  @Roles(...READ)
  orderPlan(@Param('orderId') orderId: string, @Query() query: PassportOrderQueryDto) {
    return this.service.orderPlan(orderId, variantOf(query.variant), query.supplierOrgId, query.presentationVersion);
  }

  /** ПНЗ: выпуск паспортов для готовых позиций заказа → { issued:[{incomeId,passportId}], skipped:[{incomeId,title,reason}], counts }. Повтор дублей не плодит. */
  @Post('passports/order/:orderId/issue')
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.issued', entityType: 'ProductPassport', details: (d) => ({ meta: { order: true, issued: (d as { counts?: { issued?: number } }).counts?.issued } }) })
  orderIssue(@Param('orderId') orderId: string, @Body() dto: OrderIssueDto) {
    return this.service.orderIssue(orderId, dto);
  }

  /** ПНЗ: один PDF со всеми выпущенными паспортами заказа (параметры как у GET /passports/:id/pdf). */
  @Get('passports/order/:orderId/pdf')
  @Roles(...WORK)
  @ApiOkResponse({ description: 'PDF выбранных выпущенных паспортов заказа.', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } })
  @ApiBadRequestResponse({ description: 'В том числе недоступный или нечитаемый рисунок модуля у выбранного short ПС-1.1. PDF группы в этом случае не возвращается.' })
  @ApiQuery({ name: 'variant', required: false, enum: ['short', 'full'] })
  @ApiQuery({ name: 'stamp', required: false, description: '1 — с печатью и подписью' })
  @ApiQuery({ name: 'mode', required: false, enum: ['pages', 'print'] })
  @ApiQuery({ name: 'bw', required: false, description: '1 — чёрно-белый' })
  @ApiQuery({ name: 'seal', required: false, description: 'при stamp=1: 0 — без печати (только подпись)' })
  @ApiQuery({ name: 'sign', required: false, description: 'при stamp=1: 0 — без подписи (только печать)' })
  @ApiQuery({ name: 'ids', required: false, description: 'C104: id паспортов через запятую — только они (выпущенные этого заказа); пусто — все' })
  @ApiQuery({ name: 'readOnly', required: false, description: '1 — печать без записи снимков и отметок скачивания' })
  async orderPdf(@Param('orderId') orderId: string, @Query('variant') variant: string, @Query('stamp') stamp: string, @Query('mode') mode: string, @Query('bw') bw: string, @Query('seal') seal: string, @Query('sign') sign: string, @Query('ids') ids: string, @Res({ passthrough: true }) res: Response, @Query('readOnly') readOnly?: string) {
    const only = String(ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const r = await this.pdfs.orderPdf(orderId, { stamp: stamp === '1', seal: seal === undefined ? undefined : seal !== '0', sign: sign === undefined ? undefined : sign !== '0', mode: mode === 'print' ? 'print' : 'pages', mono: bw === '1', variant: variantOf(variant), ...(this.readsWithoutWrites(readOnly) ? { readOnly: true } : {}) }, only);
    // X-Skipped-Passports — отдельные вложения позиции; X-Failed-Passports — ошибки выбранных экземпляров.
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': attachment(r.filename), ...(r.skipped.length ? { 'X-Skipped-Passports': encodeURIComponent(JSON.stringify(r.skipped)) } : {}), ...(r.failed.length ? { 'X-Failed-Passports': encodeURIComponent(JSON.stringify(r.failed)) } : {}), ...(r.skipped.length || r.failed.length ? { 'Access-Control-Expose-Headers': [r.skipped.length ? 'X-Skipped-Passports' : '', r.failed.length ? 'X-Failed-Passports' : ''].filter(Boolean).join(', ') } : {}) });
    return new StreamableFile(r.buf);
  }

  /** C076: вид паспорта нашей фирмы. Нет записи — пустые поля. Картинок нет — печать как раньше. */
  @AppSection('partners', 'passports')
  @Get('passports/look/:companyId')
  @Roles('user')
  look(@Param('companyId') companyId: string) {
    return this.looks.get(companyId);
  }

  /** Первая страница-образец: бланк, цвет, отступы. Паспорт не создаёт. */
  @AppSection('partners', 'passports')
  @Get('passports/look/:companyId/preview')
  @Roles('user')
  async lookPreview(@Param('companyId') companyId: string, @Res({ passthrough: true }) res: Response) {
    const r = await this.pdfs.previewLook(companyId);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': attachment(r.filename) });
    return new StreamableFile(r.buf);
  }

  @AppSection('partners', 'passports')
  @Patch('passports/look/:companyId')
  @Roles('manager')
  @AuditAction({ action: 'passport.look', entityType: 'Organization', idParam: 'companyId' })
  saveLook(@Param('companyId') companyId: string, @Body() dto: UpdatePassportLookDto) {
    return this.looks.save(companyId, dto);
  }

  @AppSection('partners', 'passports')
  @Post('passports/look/:companyId/:slot')
  @Roles('manager')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', {
    storage: memoryStorage(),
    limits: { fileSize: LOOK_MAX_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => cb(null, LOOK_MIME.test(file.mimetype)),
  }))
  @AuditAction({ action: 'passport.look', entityType: 'Organization', idParam: 'companyId' })
  uploadLook(@Param('companyId') companyId: string, @Param('slot') slot: string, @UploadedFile() file: { buffer: Buffer; mimetype: string; size: number } | undefined) {
    return this.looks.upload(companyId, slot, file);
  }

  @AppSection('partners', 'passports')
  @Delete('passports/look/:companyId/:slot')
  @Roles('manager')
  @AuditAction({ action: 'passport.look', entityType: 'Organization', idParam: 'companyId' })
  removeLook(@Param('companyId') companyId: string, @Param('slot') slot: string) {
    return this.looks.remove(companyId, slot);
  }

  @Get('passports/:id')
  @Roles(...VIEW)
  @ApiQuery({ name: 'readOnly', required: false, description: '1 — открыть сохранённый паспорт без синхронизации и записи' })
  findOne(@Param('id') id: string, @Query('readOnly') readOnly?: string) {
    return this.readsWithoutWrites(readOnly) ? this.service.get(id, { readOnly: true }) : this.service.get(id);
  }

  /**
   * PDF паспорта: ?stamp=1 — с печатью и подписью организации-поставщика; ?mode=print — буклет 2 стр. на A4 альбомный;
   * ?mode=stand — лист «Правила пользования» для стенда, A3 книжный (паспорт без категории — 400).
   * ?pack=passport|tech|combined — только паспорт (умолч.), только техописание из состава, или паспорт и затем техописание.
   * variant=short|full — объём текста паспорта, не путать с pack.
   */
  @Get('passports/:id/pdf')
  @Roles(...WORK)
  @ApiQuery({ name: 'stamp', required: false, description: '1 — с печатью и подписью' })
  @ApiQuery({ name: 'mode', required: false, enum: ['pages', 'print', 'stand'], description: 'pages — A5 постранично (умолч.); print — буклет на A4; stand — лист для стенда A3 (только v2)' })
  @ApiQuery({ name: 'bw', required: false, description: '1 — чёрно-белый (только v2; без цвета категории)' })
  @ApiQuery({ name: 'seal', required: false, description: 'при stamp=1: 0 — без печати (только подпись)' })
  @ApiQuery({ name: 'sign', required: false, description: 'при stamp=1: 0 — без подписи (только печать)' })
  @ApiQuery({ name: 'variant', required: false, enum: ['short', 'full'], description: 'short — только обязательные разделы (умолч.); full — плюс необязательные, если заполнены' })
  @ApiQuery({ name: 'pack', required: false, enum: ['passport', 'tech', 'combined'], description: 'passport — только паспорт (умолч., старые клиенты); tech — только техническое описание из состава; combined — паспорт, затем техописание одним PDF. Не путать с variant.' })
  @ApiQuery({ name: 'readOnly', required: false, description: '1 — печать без синхронизации, записи снимка и отметки скачивания' })
  async pdf(@Param('id') id: string, @Query('stamp') stamp: string, @Query('mode') mode: string, @Query('bw') bw: string, @Query('seal') seal: string, @Query('sign') sign: string, @Query('variant') variant: string, @Query('pack') pack: string, @Res({ passthrough: true }) res: Response, @Query('readOnly') readOnly?: string) {
    const kind = packOf(pack);
    if (mode === 'stand' && kind !== 'passport') throw new BadRequestException('Лист для стенда печатается отдельно от технического описания');
    const r = mode === 'stand' ? await this.pdfs.stand(id, this.readsWithoutWrites(readOnly)) : await this.pdfs.pdf(id, { stamp: stamp === '1', seal: seal !== '0', sign: sign !== '0', mode: mode === 'print' ? 'print' : 'pages', mono: bw === '1', variant: variantOf(variant), pack: kind, ...(this.readsWithoutWrites(readOnly) ? { readOnly: true } : {}) });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': attachment(r.filename) });
    return new StreamableFile(r.buf);
  }

  /** C062: свой PDF к номеру. Ответ — паспорт с printFile { name, hasFile:true }. */
  @Post('passports/:id/print-file')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.printFile', entityType: 'ProductPassport', idParam: 'id' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: PDF_UPLOAD_MAX_BYTES, files: 1 } }))
  savePrintFile(@Param('id') id: string, @UploadedFile() file: { buffer?: Buffer; mimetype?: string; size?: number; originalname?: string } | undefined, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.savePrintFile(id, file, user?.id);
  }

  /** Снять свой PDF: печать снова собирает паспорт на сайте. */
  @Delete('passports/:id/print-file')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.printFile', entityType: 'ProductPassport', idParam: 'id', details: () => ({ meta: { removed: true } }) })
  removePrintFile(@Param('id') id: string) {
    return this.service.removePrintFile(id);
  }

  /** Удалить прежнюю версию выпущенного паспорта (текущую — нельзя, 409). Ответ — карточка. */
  @Delete('passports/:id/revisions/:revision')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.revisionRemoved', entityType: 'ProductPassport', idParam: 'id', details: (_d, params) => ({ meta: { revisionRemoved: Number(params.revision) } }) })
  removeRevision(@Param('id') id: string, @Param('revision') revision: string) {
    return this.service.removeRevision(id, Number(revision));
  }

  /** Черновики паспортов на все позиции заказа без живого паспорта → { created, skipped, items:[{incomeId, passportId}] }. Тела нет; повтор безопасен. */
  @Post('salesorders/:id/passports/draft-all')
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.created', entityType: 'ProductPassport', details: () => ({ meta: { draftAll: true } }) })
  draftAll(@Param('id') id: string) {
    return this.service.createDraftsForOrder(id);
  }

  @Post('passports')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.created', entityType: 'ProductPassport' })
  create(@Body() dto: CreateProductPassportDto, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.create(dto, user?.id);
  }

  /** v2: пересобрать текст паспорта по справочникам и шаблону категории (снимок `textSnapshot`). Паспорт без категории — 400. */
  /** v2: правка пункта текста только для этого паспорта { sectionKey, itemKey, text } (справочники не меняются). */
  @Patch('passports/:id/snapshot-item')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.updated', entityType: 'ProductPassport', idParam: 'id', details: () => ({ meta: { snapshotItem: true } }) })
  editSnapshotItem(@Param('id') id: string, @Body() b: { sectionKey?: string; itemKey?: string; text?: string }, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.editSnapshotItem(id, b ?? {}, user?.id);
  }

  /** v2: перенести текст пункта из этого паспорта в версию шаблона его категории { sectionKey, itemKey }. */
  @Post('passports/:id/snapshot-item/promote')
  @HttpCode(200)
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.template.updated', entityType: 'PassportTemplate' })
  promoteSnapshotItem(@Param('id') id: string, @Body() b: { sectionKey?: string; itemKey?: string; text?: string; token?: string }, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.promoteSnapshotItem(id, b ?? {}, user?.id);
  }

  /** C132: правка строки описания / назначения / монтажа / правил / обслуживания только для этого паспорта { field, index?, text }. */
  @Patch('passports/:id/snapshot-field')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.updated', entityType: 'ProductPassport', idParam: 'id', details: () => ({ meta: { snapshotField: true } }) })
  editSnapshotField(@Param('id') id: string, @Body() b: { field?: string; index?: number; text?: string; part?: string; remove?: boolean }, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.editSnapshotField(id, b ?? {}, user?.id);
  }

  /** C132: «Сохранить в справочнике» — записать текст строки в её источник { field, index?, text? }; ответ { target, affected, shared }. Выданные паспорта не меняются. */
  @Post('passports/:id/snapshot-field/sources')
  @Roles(...EDIT)
  fieldSources(@Param('id') id: string, @Body() b: { field?: string; index?: number }) {
    return this.service.snapshotFieldSources(id, b ?? {});
  }

  @Post('passports/:id/snapshot-field/target')
  @Roles(...EDIT)
  fieldTarget(@Param('id') id: string, @Body() b: { field?: string; index?: number; text?: string; sourceKey?: string }) {
    return this.service.promoteSnapshotField(id, b ?? {}, true);
  }

  @Post('passports/:id/snapshot-item/target')
  @Roles(...EDIT)
  itemTarget(@Param('id') id: string, @Body() b: { sectionKey?: string; itemKey?: string; text?: string }) {
    return this.service.promoteSnapshotItem(id, b ?? {}, undefined, true);
  }

  @Post('passports/:id/snapshot-field/promote')
  @HttpCode(200)
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.template.updated', entityType: 'PassportTemplate' })
  promoteSnapshotField(@Param('id') id: string, @Body() b: { field?: string; index?: number; text?: string; token?: string; sourceKey?: string }) {
    return this.service.promoteSnapshotField(id, b ?? {});
  }

  @Post('passports/:id/snapshot')
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.updated', entityType: 'ProductPassport', idParam: 'id', details: () => ({ meta: { snapshot: true } }) })
  async snapshot(@Param('id') id: string) {
    const r = await this.service.snapshot(id);
    if (!r) throw new BadRequestException('У паспорта не выбрана категория — текст по справочникам не собирается. Выберите категорию в «Изменить»');
    return r;
  }

  /** Копия на ту же модель: новые номера, дата — сегодня, заказчик — пустой. */
  /** НМ: выпустить — номер, талон, номер изделия из счётчиков в одной транзакции; повтор — тот же номер; не хватает — 400 { missing }. */
  @Post('passports/:id/issue')
  @HttpCode(200)
  @Roles(...WORK)
  @AuditAction({ action: 'passport.issued', entityType: 'ProductPassport', idParam: 'id' })
  issue(@Param('id') id: string, @Body() expected?: PassportPresentationDto) {
    return this.service.issue(id, expected);
  }

  /** НМ: аннулировать выпущенный — { reason } обязателен; номер остаётся занятым. */
  @Post('passports/:id/annul')
  @HttpCode(200)
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.annulled', entityType: 'ProductPassport', idParam: 'id' })
  annul(@Param('id') id: string, @Body() body: { reason?: string }) {
    return this.service.annul(id, body?.reason);
  }

  @Post('passports/:id/copy')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.copied', entityType: 'ProductPassport', idParam: 'id' })
  copy(@Param('id') id: string, @Body() dto: CreateProductPassportDto) {
    return this.service.copy(id, dto);
  }

  /** C141: старый образец → книжный вид; номер, статус и история сохраняются, дальше — правка в книжке. */
  @Post('passports/:id/convert-to-book')
  @HttpCode(200)
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.converted', entityType: 'ProductPassport', idParam: 'id' })
  convertToBook(@Param('id') id: string, @Body() dto: PassportPresentationDto) {
    return this.service.convertToBook(id, dto.variant);
  }

  @Patch('passports/:id')
  @Roles(...WORK)
  @AuditAction({ action: 'passport.updated', entityType: 'ProductPassport', idParam: 'id' })
  @ApiQuery({ name: 'newRevision', required: false, description: '1 — новая редакция выпущенного паспорта (номер тот же, редакция +1)' })
  update(@Param('id') id: string, @Body() dto: UpdateProductPassportDto, @Query('newRevision') newRevision?: string, @CurrentUser() user?: AuthenticatedUser) {
    return this.service.update(id, dto, { newRevision: newRevision === '1' || newRevision === 'true', user: user as never });
  }

  @Delete('passports/:id')
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.deleted', entityType: 'ProductPassport', idParam: 'id' })
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @Post('passports/:id/restore')
  @HttpCode(200)
  @Roles(...EDIT)
  @AuditAction({ action: 'passport.restored', entityType: 'ProductPassport', idParam: 'id' })
  restore(@Param('id') id: string) {
    return this.service.restore(id);
  }
}
