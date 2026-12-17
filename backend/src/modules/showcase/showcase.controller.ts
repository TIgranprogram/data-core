import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { MoneyMaskInterceptor } from '../../common/interceptors/money-mask.interceptor';
import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Put, Query, Res, StreamableFile, UseInterceptors } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiConflictResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CounterModule } from '../counter/counter.module';
import { ShowcaseService } from './showcase.service';
import { SimilarQueryDto } from './dto/similar-query.dto';

/** «Продукция»: витрина изделий, загрузка каталога, данные КП (TASKS БЗ-4). Смотреть — все, менять — менеджер+. */
@ApiTags('Продукция')
@AppSection('products')
@UseInterceptors(MoneyMaskInterceptor)
@Controller('showcase')
export class ShowcaseController {
  constructor(private readonly s: ShowcaseService) {}

  @AppSection('products', 'passports', 'orders', 'salesorders')
  @Get()
  @Roles('admin', 'director', 'manager', 'user')
  @ApiQuery({ name: 'facetValueId', required: false, description: 'Изделия с выбранным значением признака' })
  @ApiQuery({ name: 'needsIdentification', required: false, description: '1 — изделия без действующей группы, вида или типа паспорта; причины identificationIssues, фильтр до пагинации' })
  @ApiQuery({ name: 'search', required: false }) @ApiQuery({ name: 'groupId', required: false }) @ApiQuery({ name: 'series', required: false }) @ApiQuery({ name: 'deleted', required: false }) @ApiQuery({ name: 'status', required: false, description: 'draft | active | archived | all; без него архив не показывается' }) @ApiQuery({ name: 'page', required: false }) @ApiQuery({ name: 'limit', required: false }) @ApiQuery({ name: 'facets', required: false, description: '1 — добавить facets.series: серии с числом при остальных фильтрах (воронка)' })
  list(@Query() q: Record<string, string>) { return this.s.list(q); }

  @Get('groups')
  @Roles('admin', 'director', 'manager', 'user')
  groups() { return this.s.groups(); }

  /** Похожие изделия по названию (до 5): { id, name, sku, photo, groupName }. */
  @Get('similar')
  @Roles('admin', 'director', 'manager', 'user')
  similar(@Query() q: SimilarQueryDto) { return this.s.similar(q.name ?? '', q.excludeId); }

  /** Подсказки формы изделия: разделы, группы, серии, цвета, размеры (ФИ). */
  @Get('form-values')
  @Roles('admin', 'director', 'manager', 'user')
  formValues() { return this.s.formValues(); }

  /** Массовое изменение выбранных изделий (БЗ-9): { ids, set, arrays?: { colors|sizes: add|replace } } → { updated, failed, before }. */
  @Post('bulk')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.bulk', entityType: 'Product', details: (d) => ({ updated: (d as { updated?: number }).updated }) })
  bulk(@Body() b: { ids?: unknown; set?: Record<string, unknown>; arrays?: Record<string, string> }) { return this.s.bulk(b ?? {}); }

  /** «Отменить» массовое изменение изделий: { items: [{ id, set }] }. */
  @Post('bulk/restore')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.bulk.restore', entityType: 'Product' })
  bulkRestore(@Body() b: { items?: Array<{ id?: string; set?: Record<string, unknown> }> }) { return this.s.bulkRestore(b ?? {}); }

  /** Каталог: text — колонки через Tab (вставка / прочитанный Excel), apply — записать (иначе только отчёт). */
  @Post('import')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.imported', entityType: 'Product', details: (d) => ({ result: { total: (d as { total?: number }).total, new: (d as { new?: number }).new, update: (d as { update?: number }).update } }) })
  import(@Body() b: { text?: string; apply?: boolean }) { return this.s.import(String(b?.text ?? ''), !!b?.apply); }

  /** Изделия из позиций заказов (БЗ-5): apply=false — отчёт, true — создать черновики и привязать позиции. */
  @Post('from-orders')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.from-orders', entityType: 'Product', details: (d) => ({ new: (d as { new?: number }).new, created: (d as { created?: number }).created }) })
  fromOrders(@Body() b: { apply?: boolean; picks?: { key?: string; name?: string; group?: string }[] }) { return this.s.fromOrders(!!b?.apply, b?.picks); }

  /** Изделия из паспортов (БЗ-8): модели без изделия — группы-кандидаты на объединение и число одиночных. */
  @AppSection('products', 'passports')
  @Get('from-passports')
  @Roles('admin', 'manager')
  passportGroups() { return this.s.passportGroups(); }

  /** Объединить группы в изделия { groups: [{ keys, main, name? }] } и/или изделия для остальных { rest: true }; паспорта получают productId. */
  @AppSection('products', 'passports')
  @Post('from-passports')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.from-passports', entityType: 'Product', details: (d) => ({ created: (d as { created?: number }).created, linked: (d as { linked?: number }).linked }) })
  fromPassports(@Body() b: { groups?: { keys?: string[]; main?: string; name?: string }[]; rest?: boolean }) { return this.s.fromPassports(b ?? {}); }

  /** Предпросмотр текста материалов (МИ.3): { materialsSpec } → { materialsText }; ничего не записывает. */
  @AppSection('products', 'passports')
  @Post('materials-text')
  @HttpCode(200)
  @Roles('admin', 'director', 'manager', 'user')
  materialsText(@Body() b: { materialsSpec?: unknown }) { return this.s.materialsText(b?.materialsSpec); }

  @Post('kp')
  @HttpCode(200)
  @Roles('admin', 'director', 'manager')
  @AuditAction({ action: 'showcase.kp', entityType: 'Product', details: (d) => ({ number: (d as { number?: string }).number, total: (d as { total?: number }).total }) })
  kp(@Body() b: { items?: { id: string; qty?: number; price?: number }[]; companyId?: string; customer?: string; note?: string }) { return this.s.kp(b ?? {}); }

  @AppSection('products', 'passports')
  @Get(':id')
  @Roles('admin', 'director', 'manager', 'user')
  get(@Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    const open = openSectionsFor(user);
    return this.s.get(id, { salesorders: sectionOpen(open, 'salesorders'), passports: sectionOpen(open, 'passports') });
  }

  /** Техническое описание: PDF по строкам из окна, ничего не хранит. */
  @AppSection('products', 'passports')
  @Post(':id/tech-sheet')
  @HttpCode(200)
  @Roles('admin', 'director', 'manager', 'user')
  async techSheet(@Param('id') id: string, @Body() b: { title?: string; rows?: { name?: string; text?: string }[] }, @Res({ passthrough: true }) res: Response) {
    const r = await this.s.techSheet(id, b);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="tech-sheet.pdf"; filename*=UTF-8''${encodeURIComponent(r.filename)}` });
    return new StreamableFile(r.buf);
  }

  @Get(':id/builder')
  @Roles('admin', 'director', 'manager', 'user')
  builder(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.s.builder(id, user);
  }

  @Put(':id/builder')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.builder', entityType: 'Product', idParam: 'id' })
  @ApiOkResponse({ description: 'Сохранённый состав с актуальной версией' })
  @ApiConflictResponse({ description: 'Карточка изменилась или связи с работами требуют сверки' })
  @ApiBody({ schema: { type: 'object', required: ['version', 'parts', 'rows'], properties: {
    version: { type: 'string' }, parts: { type: 'array', items: { type: 'object', required: ['id','name'], properties: {
      id: { type: 'string' }, name: { type: 'string' }, optionId: { type: 'string' },
    } } }, rows: { type: 'array', items: { type: 'object', required: ['key','partId','lineType','refId','quantity','alternatives'], properties: {
      key: { type: 'string' }, partId: { type: 'string' }, lineType: { type: 'string', enum: ['material','module','product'] },
      refId: { type: 'string' }, quantity: { type: 'number', minimum: 0.000001 },
      alternatives: { type: 'array', items: { type: 'object', required: ['refId'], properties: { refId: { type: 'string' } } } },
    } } },
  } } })
  saveBuilder(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.s.saveBuilder(id, body, user);
  }

  @Post(':id/builder/variant')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.builder.variant', entityType: 'Product' })
  @ApiBody({ schema: { type: 'object', required: ['version', 'choices'], properties: {
    version: { type: 'string' }, choices: { type: 'array', items: { type: 'object', required: ['key','refId'], properties: {
      key: { type: 'string' }, refId: { type: 'string' },
    } } },
  } } })
  builderVariant(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.s.builderVariant(id, body, user);
  }

  /**
   * Состав изделия (БЗ-5, СИ): { lines: [{ lineType?: material|product|module, materialId | productId | moduleId, quantity, notes? }], types?: [...] }.
   * Старое тело (одни материалы) работает как раньше; строки других типов, которых нет в types, сохраняются. Цикл — 400.
   */
  @Put(':id/composition')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.composition', entityType: 'Product', idParam: 'id' })
  setComposition(@Param('id') id: string, @Body() b: { lines?: Array<{ id?: string; _id?: string; lineType?: string; materialId?: string; productId?: string; moduleId?: string; quantity?: number | string; notes?: string }>; types?: string[] }) {
    return this.s.setComposition(id, b?.lines ?? [], b?.types);
  }

  /** «Взять из состава» (МИ.2): { materialsSpec, materialsText, unmatched[] } — предложение по «Составу изделия», не записывается. */
  @AppSection('products', 'passports')
  @Get(':id/materials-spec/from-composition')
  @Roles('admin', 'director', 'manager', 'user')
  materialsFromComposition(@Param('id') id: string) { return this.s.materialsFromComposition(id); }

  /** «Часто в похожих изделиях» для состава (СИ): строки составов изделий той же группы. */
  @Get(':id/composition/similar')
  @Roles('admin', 'director', 'manager', 'user')
  compositionSimilar(@Param('id') id: string) { return this.s.compositionSimilar(id); }

  /** Значения паспорта по умолчанию (БЗ-6 Э4b): { passportCategory, elements[], materialIds[], installationTypeId, isKit, ageFrom… }. Правят менеджер, директор и админ. */
  @AppSection('products', 'passports')
  @Put(':id/passport-defaults')
  @Roles('admin', 'director', 'manager')
  @AuditAction({ action: 'showcase.passportDefaults', entityType: 'Product', idParam: 'id' })
  setPassportDefaults(@Param('id') id: string, @Body() b: Record<string, unknown>) { return this.s.setPassportDefaults(id, b ?? {}); }

  @Post()
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.created', entityType: 'Product' })
  create(@Body() b: Record<string, unknown>) { return this.s.create(b ?? {}, { requireType: true }); }

  @Patch(':id')
  @ApiBody({
    schema: {
      type: 'object', additionalProperties: true,
      description: 'Обычная правка карточки или условная правка ровно одного размера либо массы.',
      properties: {
        expectedMeasurements: {
          type: 'object', additionalProperties: false,
          description: 'Условие из GET /showcase/:id. Одно поле: dimensions с длиной, шириной, высотой и единицей либо weightKg. Пустое значение — null.',
          properties: {
            dimensions: {
              type: 'object', nullable: true, additionalProperties: false,
              required: ['length', 'width', 'height', 'unit'],
              properties: {
                length: { type: 'number', nullable: true },
                width: { type: 'number', nullable: true },
                height: { type: 'number', nullable: true },
                unit: { type: 'string' },
              },
            },
            weightKg: { type: 'number', nullable: true },
          },
        },
      },
    },
  })
  @ApiConflictResponse({ description: 'Измерения изменились или указан занятый артикул.' })
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.updated', entityType: 'Product', idParam: 'id' })
  update(@Param('id') id: string, @Body() b: Record<string, unknown>) { return this.s.update(id, b ?? {}); }

  @Delete(':id')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.deleted', entityType: 'Product', idParam: 'id' })
  remove(@Param('id') id: string) { return this.s.remove(id); }

  /** Присвоить артикул группы: без confirm — отчёт (сколько паспортов), с confirm — присвоить. */
  @Post(':id/assign-sku')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.sku-assigned', entityType: 'Product', idParam: 'id' })
  assignSku(@Param('id') id: string, @Body() b: { confirm?: boolean }) { return this.s.assignSku(id, !!b?.confirm); }

  /** Клон изделия: копия со всеми полями, фото, составом и значениями паспорта; имя «… (копия)», артикул — автоартикул группы. Права как у создания. */
  @Post(':id/clone')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.cloned', entityType: 'Product', idParam: 'id' })
  clone(@Param('id') id: string) { return this.s.clone(id); }

  /** Другие варианты изделия (ВР): основное и варианты семейства, без самого изделия. */
  @AppSection('products', 'passports', 'orders', 'salesorders')
  @Get(':id/variants')
  variants(@Param('id') id: string) { return this.s.variantsOf(id); }

  /** Вариант изделия (ВР): клон + связь с основным, артикул `<основной>.<n>`. Права как у создания. */
  @Post(':id/variant')
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.variant-created', entityType: 'Product', idParam: 'id' })
  makeVariant(@Param('id') id: string) { return this.s.makeVariant(id); }

  @Post(':id/restore')
  @HttpCode(200)
  @Roles('admin', 'manager')
  @AuditAction({ action: 'showcase.restored', entityType: 'Product', idParam: 'id' })
  restore(@Param('id') id: string) { return this.s.restore(id); }
}

@Module({ imports: [CounterModule], controllers: [ShowcaseController], providers: [ShowcaseService], exports: [ShowcaseService] })
export class ShowcaseModule {}
