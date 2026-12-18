import { ProjectParts, ProjectAssembly, PART_BYTES } from './project-parts';
import {
  BadRequestException, Body, CanActivate, PayloadTooLargeException, Controller, ExecutionContext, ForbiddenException, Get, Param, ParseIntPipe,
  Patch, Post, Put, Query, StreamableFile, UploadedFiles, UseGuards, UseInterceptors, Header, HttpCode,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { AuditAction } from '../../common/decorators/audit-action.decorator';
import { CurrentUser, getAuthenticatedUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { canOpenProjects } from './project-card-access';
import { OfferProjectsService } from './offer-projects.service';
import { ProjectDraftSelection, ProjectEdit, ProjectTemplatePreview, ProjectVersion } from './project.dto';
import { ProjectTemplateEdit } from './project-template';
import type { ExportType } from './project-download';

class ProjectAccess implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const user = getAuthenticatedUser(ctx);
    if (!canOpenProjects(user)) {
      throw new ForbiddenException('Редактор проектов требует прав на КП и денежные документы');
    }
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string> }>();
    if (req.headers['content-type']?.startsWith('multipart/form-data')) {
      const size = Number(req.headers['content-length']);
      if (!Number.isSafeInteger(size) || size <= 0 || size > 65 * 1024 * 1024) {
        throw new PayloadTooLargeException('Укажите размер запроса. Комплект проекта ограничен 64 МБ');
      }
    }
    return true;
  }
}
type Upload = { originalname: string; buffer: Buffer };
const previewTracker = (_req: unknown, ctx: ExecutionContext) => getAuthenticatedUser(ctx).id;
const mime: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
function download(bytes: Buffer, name: string) {
  const type = mime[name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
  return new StreamableFile(bytes, { type, length: bytes.length, disposition: "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, '%27') });
}

@ApiTags('КП')
@AppSection('offers')
@Roles('admin', 'manager')
@UseGuards(ProjectAccess)
@Controller('offers/projects')
export class OfferProjectsController {
  constructor(private readonly projects: OfferProjectsService, private readonly parts: ProjectParts) {}

  @Get()
  @ApiQuery({ name: 'projectKey', required: false })
  list(@CurrentUser() user: AuthenticatedUser, @Query('projectKey') key?: string) {
    return this.projects.list(user, key);
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiQuery({ name: 'createOnly', required: false })
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: {
    file: { type: 'string', format: 'binary' }, documents: { type: 'array', items: { type: 'string', format: 'binary' } },
  } } })
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  @AuditAction({ action: 'offer.project.import', entityType: 'OfferProject' })
  @UseInterceptors(FileFieldsInterceptor([{ name: 'file', maxCount: 1 }, { name: 'documents', maxCount: 10 }], {
    storage: memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 + 1, files: 11, fields: 0 },
  }))
  upload(@CurrentUser() user: AuthenticatedUser, @UploadedFiles() uploads: { file?: Upload[]; documents?: Upload[] },
    @Query('createOnly') flag?: string) {
    if (!uploads?.file?.[0]?.buffer?.length) throw new BadRequestException('Выберите ZIP проекта');
    if (flag !== undefined && flag !== '1') throw new BadRequestException('Неизвестный режим создания');
    return this.projects.upload(user, uploads.file[0].buffer, uploads.documents ?? [], flag === '1');
  }

  @Post('parts/:uploadId/:index')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @Throttle({ default: { limit: 32, ttl: 60000 } })
  @UseInterceptors(FileFieldsInterceptor([{ name: 'file', maxCount: 1 }], {
    storage: memoryStorage(), limits: { fileSize: PART_BYTES + 1, files: 1, fields: 0 },
  }))
  part(@CurrentUser() user: AuthenticatedUser, @Param('uploadId') id: string, @Param('index', ParseIntPipe) index: number,
    @UploadedFiles() uploads: { file?: Upload[] }) {
    return this.parts.put(user, id, index, uploads?.file?.[0]?.buffer);
  }

  @Post('assemble')
  @ApiQuery({ name: 'createOnly', required: false })
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  @AuditAction({ action: 'offer.project.import', entityType: 'OfferProject' })
  assemble(@CurrentUser() user: AuthenticatedUser, @Body() input: ProjectAssembly, @Query('createOnly') flag?: string) {
    if (flag !== undefined && flag !== '1') throw new BadRequestException('Неизвестный режим создания');
    const { archive, documents } = this.parts.collect(user, input);
    return this.projects.upload(user, archive, documents, flag === '1');
  }

  @Get('templates/:companyId')
  @Header('Cache-Control', 'private, no-store')
  template(@CurrentUser() user: AuthenticatedUser, @Param('companyId') companyId: string) {
    return this.projects.template(user, companyId);
  }

  @Put('templates/:companyId')
  @AuditAction({ action: 'offer.project.template', entityType: 'OfferProjectTemplate', idParam: 'companyId' })
  saveTemplate(@CurrentUser() user: AuthenticatedUser, @Param('companyId') companyId: string, @Body() dto: ProjectTemplateEdit) {
    return this.projects.saveTemplate(user, companyId, dto);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.projects.get(user, id);
  }

  @Get(':id/product-drafts')
  @Header('Cache-Control', 'private, no-store')
  productDrafts(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.projects.productDrafts(user, id);
  }

  @Post(':id/product-drafts')
  @HttpCode(200)
  @AuditAction({ action: 'offer.project.product-drafts', entityType: 'OfferProject', idParam: 'id' })
  applyDrafts(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ProjectDraftSelection) {
    return this.projects.applyDrafts(user, id, dto);
  }

  @Patch(':id')
  @AuditAction({ action: 'offer.project.edit', entityType: 'OfferProject', idParam: 'id' })
  save(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ProjectEdit) {
    return this.projects.save(user, id, dto);
  }

  @Post(':id/approve/:companyId')
  @AuditAction({ action: 'offer.project.approve', entityType: 'OfferProject', idParam: 'id' })
  approve(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Param('companyId') companyId: string, @Body() dto: ProjectVersion) {
    return this.projects.approve(user, id, companyId, dto.version);
  }

  @Post(':id/issue')
  @AuditAction({ action: 'offer.project.issue', entityType: 'OfferProject', idParam: 'id' })
  issue(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ProjectVersion) {
    return this.projects.issue(user, id, dto.version);
  }

  @Get(':id/original')
  @Header('Cache-Control', 'private, no-store')
  async original(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    const file = await this.projects.file(user, id, 'original', 0);
    return download(file.bytes, file.name);
  }

  @Get(':id/images/:index')
  @Header('Cache-Control', 'private, no-store')
  async image(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Param('index', ParseIntPipe) index: number) {
    const file = await this.projects.file(user, id, 'images', index);
    return download(file.bytes, file.name);
  }

  @Get(':id/documents/:index')
  @Header('Cache-Control', 'private, no-store')
  async document(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Param('index', ParseIntPipe) index: number) {
    const file = await this.projects.file(user, id, 'documents', index);
    return download(file.bytes, file.name);
  }

  private async export(user: AuthenticatedUser, id: string, kind: ExportType, version: number, companyId?: string) {
    const bytes = await this.projects.download(user, id, kind, version, companyId);
    return download(bytes, (kind.startsWith('preview-') ? 'На проверку' : kind.startsWith('client-') ? 'КП' : 'Внутренний расчёт') + '-' + id.slice(-6) + (companyId ? '-' + companyId.slice(-6) : '') + '-v' + version + (kind.endsWith('pdf') ? '.pdf' : '.xlsx'));
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/zip')
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  async zip(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number) {
    const bytes = await this.projects.zip(user, id, version);
    return download(bytes, 'КП-' + id.slice(-6) + '-v' + version + '.zip');
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/excel')
  excel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number) {
    return this.export(user, id, 'excel', version);
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/pdf')
  pdf(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number) {
    return this.export(user, id, 'pdf', version);
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/preview-excel')
  @ApiQuery({ name: 'companyId', required: true })
  previewExcel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number, @Query('companyId') companyId: string) {
    return this.export(user, id, 'preview-excel', version, companyId);
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/preview-pdf')
  @ApiQuery({ name: 'companyId', required: true })
  previewPdf(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number, @Query('companyId') companyId: string) {
    return this.export(user, id, 'preview-pdf', version, companyId);
  }

  @Post(':id/preview-pdf')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({
    short: { limit: 3, ttl: 1000, getTracker: previewTracker },
    long: { limit: 30, ttl: 60000, getTracker: previewTracker },
  })
  @ApiOkResponse({ description: 'Проверочный PDF с временным оформлением без сохранения и выпуска',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } })
  async previewTemplate(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ProjectTemplatePreview) {
    const bytes = await this.projects.previewTemplate(user, id, dto);
    return new StreamableFile(bytes, { type: 'application/pdf', length: bytes.length, disposition: 'inline' });
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/client-pdf')
  @ApiQuery({ name: 'companyId', required: true })
  clientPdf(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number, @Query('companyId') companyId: string) {
    return this.export(user, id, 'client-pdf', version, companyId);
  }

  @Header('Cache-Control', 'private, no-store')
  @Get(':id/client-excel')
  @ApiQuery({ name: 'companyId', required: true })
  clientExcel(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('version', ParseIntPipe) version: number, @Query('companyId') companyId: string) {
    return this.export(user, id, 'client-excel', version, companyId);
  }
}
