import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBody, ApiConflictResponse, ApiNotFoundResponse, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { MoneyMaskInterceptor } from '../../common/interceptors/money-mask.interceptor';
import { DictsService } from './dicts.service';
import { canSeePayroll } from '../../common/roles-hierarchy';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import { stockScopeFor } from '../../common/stock-scope';
import { hideContacts, hideLogin, hidePayroll } from './dicts.payroll';
import { canLinkLogin, loginBody } from './dicts.person-login';

/** SK-8d: «Сотрудники» без оплаты, если раздел «ФОТ» для роли закрыт. */
const payrollMask = <T>(key: string, user: AuthenticatedUser | undefined, res: T): T => {
  if (key !== 'persons') return res;
  let out = !canSeePayroll(user) || !sectionOpen(openSectionsFor(user), 'payroll') ? hidePayroll(res) : res;
  if (!canLinkLogin(user)) out = hideLogin(out); // вход сотрудника видят только администратор и директор (C050)
  if (onlyMyTasks(user)) out = hideContacts(out); // рабочему с одним разделом «Мои задания» чужие телефоны не отдаём
  return out;
};

/** Роль открывает только «Мои задания» (рабочий): справочник нужен ему лишь для имён. */
const onlyMyTasks = (user: AuthenticatedUser | undefined): boolean => {
  const open = openSectionsFor(user);
  return !!open && open.size > 0 && [...open].every((s) => s === 'my-tasks');
};

/** Ставку и вид оплаты не принимаем от тех, кому ФОТ закрыт. */
const payrollBody = (key: string, user: AuthenticatedUser | undefined, body: Record<string, unknown>) => {
  if (key === 'persons' && !canSeePayroll(user) && body) { delete body.salaryRate; delete body.salaryKind; }
  return key === 'persons' ? loginBody(user, body) : body; // вход привязывает только администратор или директор
};

/**
 * «Справочники» приложения (TASKS СП.4–СП.8): категории, единицы, цвета, сотрудники, виды работ, графики выплат,
 * типы счетов, услуги. Читают все; правят — менеджер и старше; ставка сотрудника видна только денежным ролям.
 * В журнал изменений пишется под entityType `DictItem`, entityId — ObjectId записи.
 */
@ApiTags('Справочники')
@UseInterceptors(MoneyMaskInterceptor)
@Controller('dicts')
export class DictsController {
  constructor(private readonly dicts: DictsService) {}

  @Get()
  @Roles('user')
  groups() {
    return this.dicts.groups();
  }

  @Get(':key')
  @Roles('user')
  @ApiQuery({ name: 'search', required: false })
  async list(@Param('key') key: string, @Query('search') search?: string, @CurrentUser() user?: AuthenticatedUser) {
    const result = payrollMask(key, user, await this.dicts.list(key, search));
    return stockScopeFor(user) ? { ...result, dict: { ...result.dict, readOnly: true } } : result;
  }

  @Get(':key/candidates')
  @Roles('manager')
  candidates(@Param('key') key: string) {
    return this.dicts.candidates(key);
  }

  @Post(':key/import')
  @HttpCode(200)
  @Roles('manager')
  @AuditAction({ action: 'dict.imported', entityType: 'DictItem', details: (d, p) => ({ meta: { dict: p.key, ...(d as object) } }) })
  importNames(@Param('key') key: string, @Body() body: { names?: string[] }, @CurrentUser() user: AuthenticatedUser) {
    this.dicts.assertCanEdit(key, user);
    return this.dicts.importNames(key, body?.names);
  }

  /** Занято ли значение и где (объявлен раньше общего `:key/:id`). */
  @Get(':key/:id/usage')
  @Roles('user')
  usage(@Param('key') key: string, @Param('id') id: string) {
    return this.dicts.usage(key, id);
  }

  @Get(':key/:id')
  @Roles('user')
  async get(@Param('key') key: string, @Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    return payrollMask(key, user, await this.dicts.get(key, id));
  }

  @Post(':key')
  @Roles('manager')
  @AuditAction({ action: 'dict.created', entityType: 'DictItem' })
  async create(@Param('key') key: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthenticatedUser) {
    this.dicts.assertCanEdit(key, user);
    return payrollMask(key, user, await this.dicts.create(key, payrollBody(key, user, body)));
  }

  @Patch(':key/:id')
  @Roles('manager')
  @AuditAction({ action: 'dict.updated', entityType: 'DictItem', idParam: 'id' })
  async update(@Param('key') key: string, @Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthenticatedUser) {
    this.dicts.assertCanEdit(key, user);
    return payrollMask(key, user, await this.dicts.update(key, id, payrollBody(key, user, body)));
  }

  @Delete(':key/:id')
  @Roles('manager')
  @AuditAction({ action: 'dict.deleted', entityType: 'DictItem', idParam: 'id', details: (_d, p) => ({ meta: { dict: p.key } }) })
  remove(@Param('key') key: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: Record<string, unknown> = {}) {
    this.dicts.assertCanEdit(key, user);
    return this.dicts.remove(key, id, user, body);
  }

  @Post(':key/:id/restore')
  @HttpCode(200)
  @Roles('manager')
  @AuditAction({ action: 'dict.restored', entityType: 'DictItem', idParam: 'id', details: (_d, p) => ({ meta: { dict: p.key } }) })
  async restore(@Param('key') key: string, @Param('id') id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: Record<string, unknown> = {}) {
    this.dicts.assertCanEdit(key, user);
    return payrollMask(key, user, await this.dicts.restore(key, id, body));
  }

  @Post(':key/:id/merge')
  @ApiBody({ schema: { type: 'object', required: ['intoId'], properties: {
    intoId: { type: 'string', description: 'ObjectId цели, допускается префикс ключа справочника' },
    expectedTargetUpdatedAt: { type: 'string', format: 'date-time', nullable: true, description: 'Версия цели из последнего чтения' },
  } } })
  @ApiOkResponse({ description: 'Актуальная запись цели и результаты переноса', schema: {
    type: 'object', additionalProperties: true, required: ['id', 'moved'],
    properties: {
      id: { type: 'string' }, moved: { type: 'integer', minimum: 0 },
      archiveSkipped: { type: 'integer', minimum: 0, description: 'Число пропущенных архивных ссылок (если встретились)' },
    },
  } })
  @ApiBadRequestResponse({ description: 'Неверный ID, версия или объединение с собой' })
  @ApiNotFoundResponse({ description: 'Справочник или живое значение не найдено' })
  @ApiConflictResponse({ description: 'Несовместимая область, неполный перенос или устаревшая запись' })
  @HttpCode(200)
  @Roles('manager')
  // журнал «dict.merged» (с id перенесённых записей) пишет сам сервис
  merge(@Param('key') key: string, @Param('id') id: string, @Body() body: { intoId?: string; expectedTargetUpdatedAt?: unknown }, @CurrentUser() user: AuthenticatedUser) {
    this.dicts.assertCanEdit(key, user);
    return this.dicts.merge(key, id, String(body?.intoId ?? ''), user, body?.expectedTargetUpdatedAt);
  }
}
