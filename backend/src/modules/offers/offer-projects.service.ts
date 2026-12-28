import { scopeOf } from './project-card-access';
import { OfferBackgroundsService } from './offer-backgrounds.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createHash } from 'crypto';
import { Types, type ClientSession, type Connection } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { oid } from '../../common/list-query';
import { OffersService } from './offers.service';
import { parseOfferProject } from './project-import';
import { calculateLines } from './project-export-data';
import { createExport, createProjectZip, type ExportType } from './project-download';
import { prepareProjectFiles, readProjectFile, readProjectFiles, type ProjectFile } from './project-files';
import { editLine, projectCatalog, type SavedLine } from './project-match';
import { compositionChanges, projectComposition, type ProjectComposition } from './project-composition';
import { issuedLine, prepareIssueSnapshots, type IssuedPack, type IssueSnapshot } from './project-issue';
import type { ProjectDraftSelection, ProjectEdit, ProjectTemplatePreview } from './project.dto';
import { bindDrafts, draftPlan, requireDraftAccess } from './project-drafts';
import { defaultProjectTemplate, type ProjectTemplateEdit } from './project-template';
import { canApprove, projectSnapshot, projectTerms, requireApprover, type SavedCompany } from './project-approval';

type Actor = AuthenticatedUser;
type Project = {
  _id: Types.ObjectId; scope: string; createdAt: Date; createdBy: string; updatedBy: string;
  projectKey: string; revision: number; title: string; customer: string; digest: string;
  lines: SavedLine[]; documents: (ProjectFile & { name: string })[]; archive: ProjectFile;
  approvedComposition?: ProjectComposition;
  companies: SavedCompany[]; version: number; issued?: IssuedPack; issueSnapshots?: IssueSnapshot[];
};
type TemplateRecord = ProjectTemplateEdit & { _id: Types.ObjectId; updatedBy: string; updatedAt: Date };
const stale = () => new ConflictException('КП изменилось. Откройте свежую версию перед продолжением');

@Injectable()
export class OfferProjectsService {
  constructor(@InjectConnection() private readonly connection: Connection, private readonly offers: OffersService, private readonly bgs: OfferBackgroundsService) {}
  private get db() { return this.connection.db!; }
  private get projects() { return this.db.collection<Project>('offerprojects'); }
  private get templates() { return this.db.collection<TemplateRecord>('offerprojecttemplates'); }

  private async company(user: Actor, companyId: string) {
    const firm = (await this.offers.companies()).items.find(f => f.id === companyId);
    if (!firm || (user.organizationId && user.organizationId !== companyId)) throw new NotFoundException('Фирма КП не найдена');
    return { id: oid(companyId, 'фирмы'), name: firm.name };
  }

  async template(user: Actor, companyId: string) {
    const firm = await this.company(user, companyId);
    const saved = await this.templates.findOne({ _id: firm.id });
    return { version: saved?.version ?? 0, template: saved?.template ?? defaultProjectTemplate(firm.name), canSave: canApprove(user, companyId) };
  }

  async saveTemplate(user: Actor, companyId: string, dto: ProjectTemplateEdit) {
    requireApprover(user, companyId);
    const { id: _id } = await this.company(user, companyId);
    projectTerms(dto.template);
    const changes = { template: dto.template, version: dto.version + 1, updatedAt: new Date(), updatedBy: user.id };
    const conflict = () => new ConflictException('Шаблон фирмы изменился. Откройте свежую версию');
    try {
      if (!dto.version) await this.templates.insertOne({ _id, ...changes });
      else if (!(await this.templates.updateOne({ _id, version: dto.version }, { $set: changes })).modifiedCount) throw conflict();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw conflict();
      throw error;
    }
    return { version: changes.version, template: changes.template, canSave: true };
  }

  async list(user: Actor, projectKey?: string) {
    if (projectKey !== undefined && (typeof projectKey !== 'string' || !projectKey.trim() || projectKey.length > 128)) {
      throw new BadRequestException('Укажите ключ КП');
    }
    const items = await this.projects.aggregate([
      { $match: { scope: scopeOf(user), ...(projectKey ? { projectKey } : {}) } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $project: { _id: 0, id: { $toString: '$_id' }, title: 1, projectKey: 1, revision: 1, version: 1, createdAt: 1, isIssued: { $ne: [{ $ifNull: ['$issued', null] }, null] }, lineCount: { $size: '$lines' } } },
    ]).toArray();
    return { items, total: items.length, page: 1, limit: items.length };
  }

  private async find(user: Actor, id: string, session?: ClientSession) {
    const row = await this.projects.findOne({ _id: oid(id, 'КП'), scope: scopeOf(user) }, { session });
    if (!row) throw new NotFoundException('КП не найдено');
    return row;
  }

  async upload(user: Actor, archive: Buffer, attachments: { originalname: string; buffer: Buffer }[], createOnly: boolean) {
    const src = await parseOfferProject(archive, attachments);
    const files = prepareProjectFiles(src, archive);
    const scope = scopeOf(user);
    // Уникальность обеспечивает штатный индекс _id, в том числе при одновременных запросах.
    const key = JSON.stringify([scope, src.projectKey, src.revision]);
    const _id = new Types.ObjectId(createHash('sha256').update(key).digest('hex').slice(0, 24));
    const replay = async () => {
      const before = await this.find(user, String(_id));
      if (createOnly || before.digest !== files.digest || before.projectKey !== src.projectKey || before.revision !== src.revision) {
        throw new ConflictException('Редакция уже загружена. Откройте её или укажите новую редакцию');
      }
      return { ...await this.describe(user, before), repeated: true, created: false };
    };
    if (await this.projects.findOne({ _id }, { projection: { _id: 1 } })) return replay();
    const catalog = await projectCatalog(this.db);
    const record: Project = {
      _id, scope, projectKey: src.projectKey, revision: src.revision, title: src.title, version: 1,
      createdBy: user.id, updatedBy: user.id, createdAt: new Date(), digest: files.digest,
      customer: '', companies: [], lines: files.lines.map(catalog.initial), documents: files.documents, archive: files.archive,
    };
    const view = await this.describe(user, record, catalog);
    try {
      await this.connection.transaction(async session => {
        await this.projects.insertOne(record, { session });
        await files.write(this.db, session);
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return replay();
      throw error;
    }
    return { ...view, repeated: false, created: true };
  }

  private async describe(user: Actor, row: Project, provided?: Awaited<ReturnType<typeof projectCatalog>>, current?: ProjectComposition) {
    const catalog = provided ?? await projectCatalog(this.db);
    const lines = row.lines.map(l => catalog.describe(l, !!row.issued));
    const firms = (await this.offers.companies()).items;
    const issues: string[] = [];
    if (!row.customer.trim()) issues.push('Укажите заказчика');
    if (!row.companies.length) issues.push('Выберите фирму');
    const total = (markupPct: number) => calculateLines(lines, markupPct).total;
    if (!row.companies.length) total(0);
    const selected = row.companies.map(f => {
      const firm = firms.find(c => c.id === f.companyId);
      if (!firm || (row.scope && row.scope !== f.companyId)) throw new BadRequestException('Недоступная фирма КП');
      const snapshot = row.issued && row.issueSnapshots?.find(s => s.companyId === f.companyId);
      if (!snapshot && !firm.hasBlank) issues.push('Нет бланка фирмы ' + firm.name);
      // Версию фиксируем при согласовании. Выпущенные и согласованные до обновления документы сохраняют прежнюю вёрстку.
      // Черновики до появления шаблонов сохраняют исходный classic, как и PATCH без template.
      const pdfEdition = row.issued || f.approval ? f.pdfEdition : 3;
      return { ...f, pdfEdition, name: snapshot?.name ?? firm.name, total: total(f.markupPct), template: f.template ?? (row.issued ? undefined : defaultProjectTemplate()) };
    });
    const ready = !issues.length && lines.every(l => !l.issues.length);
    // Готовность к согласованию сохраняется. Устаревшие подписи скрываем до нового согласования.
    if (!row.issued && row.companies.some(c => c.approval)) {
      const changes = compositionChanges(row.lines, row.approvedComposition, current ?? await projectComposition(this.db, row.lines),
        row.companies.some(c => canApprove(user, c.companyId)));
      if (changes.length) {
        issues.push(...changes);
        for (const firm of selected) delete firm.approval;
      }
    }
    const companies = selected.map(f => ({
      ...f, approved: !!f.approval, canApprove: ready && !row.issued && !f.approval && canApprove(user, f.companyId),
    }));
    const { projectKey, title, revision, version, customer, createdAt, issued } = row;
    return {
      id: String(row._id), projectKey, title, revision, version, customer, createdAt, issued, companies, lines, issues,
      ready,
      documents: row.documents.map(({ name }, index) => ({ name, index })),
    };
  }

  async get(user: Actor, id: string) {
    return this.describe(user, await this.find(user, id));
  }

  private async editableDraft(user: Actor, id: string, session?: ClientSession) {
    requireDraftAccess(user);
    const row = await this.find(user, id, session);
    if (row.issued || row.companies.some(c => c.approval)) {
      throw new ConflictException('КП согласовано или выпущено. Привязка черновиков недоступна');
    }
    return row;
  }

  async productDrafts(user: Actor, id: string) {
    const row = await this.editableDraft(user, id);
    const { plan, planHash } = await draftPlan(this.db, row._id, row.version, row.lines);
    const items = plan.map(({ sourceKey, sourceNo, name, action, reason, sku }) =>
      ({ sourceKey, sourceNo, name, action, reason, ...(sku ? { sku } : {}) }));
    return { version: row.version, planHash, items };
  }

  async applyDrafts(user: Actor, id: string, dto: ProjectDraftSelection) {
    try {
      return await this.connection.transaction(async session => {
        const row = await this.editableDraft(user, id, session);
        if (row.version !== dto.version) throw stale();
        // Один барьер для всех проектов: конкурирующий запуск перечитает и похожие карточки.
        await this.db.collection('counters').updateOne({ entity: 'offer-projects', prefix: 'product-drafts', year: 0 },
          { $inc: { seq: 1 } }, { upsert: true, session });
        const { lines, catalog } = await bindDrafts(this.db, session, row._id, row.lines, dto);
        const changes = { lines, version: row.version + 1, updatedBy: user.id };
        const filter = { _id: row._id, scope: row.scope, version: row.version, issued: { $exists: false }, 'companies.approval': { $exists: false } };
        if (!(await this.projects.updateOne(filter, { $set: changes }, { session })).modifiedCount) throw stale();
        return this.describe(user, { ...row, ...changes }, catalog);
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ConflictException('Каталог изменился. Проверьте позиции заново');
      throw error;
    }
  }

  async save(user: Actor, id: string, dto: ProjectEdit) {
    const row = await this.find(user, id);
    if (row.issued || row.version !== dto.version) throw stale();
    if (row.lines.length !== dto.lines.length) throw new BadRequestException('Сохраните все строки КП');
    if (new Set(dto.companies.map(c => c.companyId)).size !== dto.companies.length) throw new BadRequestException('Фирма выбрана дважды');
    const catalog = await projectCatalog(this.db);
    const lines = row.lines.map((l, i) => catalog.save(editLine(l, dto.lines[i])));
    const before = new Map(row.companies.map(c => [c.companyId, c]));
    const ids = dto.companies.filter(c => !c.template && !before.has(c.companyId)).map(c => oid(c.companyId, 'фирмы'));
    const defaults = ids.length ? await this.templates.find({ _id: { $in: ids } }).toArray() : [];
    const firms = ids.length ? (await this.offers.companies()).items : [];
    const companies = dto.companies.map(c => projectSnapshot(c, before.get(c.companyId), defaults.find(t => String(t._id) === c.companyId)?.template
      ?? defaultProjectTemplate(firms.find(f => f.id === c.companyId)?.name)));
    const changes = { customer: dto.customer.trim(), companies, lines, updatedBy: user.id, version: row.version + 1 };
    const view = await this.describe(user, { ...row, ...changes }, catalog);
    const result = await this.projects.updateOne({ _id: row._id, scope: row.scope, version: row.version, issued: { $exists: false } }, { $set: changes, $unset: { approvedComposition: '' } });
    if (!result.modifiedCount) throw stale();
    return view;
  }

  async file(user: Actor, id: string, kind: 'original' | 'images' | 'documents', index: number) {
    const row = await this.find(user, id);
    const doc = row.documents[index];
    const file = kind === 'original' ? row.archive : kind === 'images' ? row.lines[index]?.image : doc;
    if (!file) throw new NotFoundException('Нет такого файла КП');
    const name = kind === 'original' ? 'project.zip' : kind === 'images' ? 'image.jpg' : doc.name;
    return { bytes: await readProjectFile(this.db, file), name };
  }

  // Ссылки на части бланков нужны только печати, в ответ GET не попадают.
  private async exportView(user: Actor, row: Project) {
    return { ...await this.describe(user, row), issueSnapshots: row.issueSnapshots };
  }

  async download(user: Actor, id: string, kind: ExportType, version: number, companyId?: string) {
    const row = await this.find(user, id);
    if (row.version !== version) throw stale();
    const view = await this.exportView(user, row);
    return createExport(this.db, this.bgs, view, row.lines, kind, companyId);
  }

  async previewTemplate(user: Actor, id: string, dto: ProjectTemplatePreview) {
    const row = await this.find(user, id);
    if (row.issued || row.version !== dto.version) throw stale();
    const selected = row.companies.filter(c => c.companyId === dto.companyId);
    if (selected.length !== 1) throw new BadRequestException('Выберите фирму для КП');
    // Как при сохранении проверяем условия, но заменяем шаблон только в копии для печати.
    const draft = projectSnapshot({ ...selected[0], template: dto.template });
    const companies = row.companies.map(c => c.companyId === dto.companyId ? draft : c);
    const view = await this.exportView(user, { ...row, companies });
    const bytes = await createExport(this.db, this.bgs, view, row.lines, 'preview-pdf', dto.companyId);
    // Пока собирались фотографии и PDF, проект могли изменить или выпустить.
    if (!await this.projects.findOne({
      _id: row._id, scope: scopeOf(user), version: dto.version, issued: { $exists: false },
    }, { projection: { _id: 1 } })) throw stale();
    return bytes;
  }

  async cardPdf(user: Actor, projectId: string, companyId: string, cardId: string) {
    const row = await this.find(user, projectId);
    const company = row.companies.find(c => c.companyId === companyId);
    if (!company || !row.issued?.items.some(i => i.companyId === companyId && i.id === cardId.toLowerCase())) {
      throw new ConflictException('Состав выпуска изменился. Сверьте карточку с исходным КП');
    }
    // До C339 снимка шаблона не было. Для таких карточек остаётся прежняя печать.
    if (!company.template && !row.issueSnapshots) return null;
    return createExport(this.db, this.bgs, await this.exportView(user, row), row.lines, 'client-pdf', companyId);
  }

  async zip(user: Actor, id: string, version: number) {
    const row = await this.find(user, id);
    if (row.version !== version) throw stale();
    const view = await this.exportView(user, row);
    return createProjectZip(this.db, this.bgs, view, row.lines);
  }

  async approve(user: Actor, id: string, companyId: string, version: number) {
    requireApprover(user, companyId);
    const row = await this.find(user, id);
    if (row.issued || row.version !== version) throw stale();
    const approvedComposition = await projectComposition(this.db, row.lines);
    const view = await this.describe(user, row, undefined, approvedComposition);
    const target = view.companies.find(c => c.companyId === companyId);
    if (!target) throw new BadRequestException('Выберите фирму для КП');
    if (!view.ready) throw new ConflictException('Сначала заполните пропуски и проверьте все строки');
    if (target.approved) return view;
    const approval = { by: user.id, username: user.username, at: new Date() };
    // Первое согласование нового состава не должно переносить подписи остальных фирм со старого.
    const companies = row.companies.map((c, i) => {
      if (c.companyId === companyId) return { ...c, template: target.template, pdfEdition: target.pdfEdition, approval };
      if (c.approval && !view.companies[i].approved) return projectSnapshot(c, c);
      return c;
    });
    const result = await this.projects.updateOne({ _id: row._id, scope: row.scope, version, issued: { $exists: false } },
      { $set: { companies, approvedComposition, updatedBy: user.id }, $inc: { version: 1 } });
    if (!result.modifiedCount) throw stale();
    return this.get(user, id);
  }

  async issue(user: Actor, id: string, version: number) {
    const row = await this.find(user, id);
    if (row.issued && (version === row.version - 1 || version === row.version)) return this.describe(user, row);
    if (row.version !== version) throw stale();
    const view = await this.describe(user, row);
    if (!view.ready) throw new ConflictException('Сначала заполните пропуски и проверьте все строки');
    if (view.issues.length) throw new ConflictException(view.issues.join('\n'));
    // В представлении старого проекта возможен подставной шаблон. Выпуск требует сохранённого снимка.
    if (!row.companies.every(c => c.approval && c.template)) throw new ConflictException('Согласуйте цены каждой выбранной фирмы');
    const saveSnapshots = await prepareIssueSnapshots(this.bgs, view.companies);
    await readProjectFiles(this.db, row.lines.map(l => l.image!));
    try {
      await this.offers.createPack({
        customer: row.customer, title: row.title,
        companies: row.companies.map(f => ({ companyId: f.companyId, markupPercent: f.markupPct })),
        items: row.lines.map(l => issuedLine(l)),
      }, user, {
        projectId: id, photos: row.lines.map(l => l.image!),
        layouts: new Map(row.companies.map(f => [f.companyId, f.template!.layout])),
        terms: new Map(row.companies.map(f => [f.companyId, projectTerms(f.template!)])),
        save: async (session, issued) => {
          const catalog = await projectCatalog(this.db, session);
          row.lines.forEach(catalog.save);
          const current = await projectComposition(this.db, row.lines, session);
          const changes = compositionChanges(row.lines, row.approvedComposition, current, row.companies.some(c => canApprove(user, c.companyId)));
          if (changes.length) throw new ConflictException(changes.join('\n'));
          const issueSnapshots = await saveSnapshots(this.db, session, row._id, issued);
          const result = await this.projects.updateOne({ _id: row._id, scope: row.scope, version, issued: { $exists: false } },
            { $set: { issued, issueSnapshots, updatedBy: user.id }, $inc: { version: 1 } }, { session });
          if (!result.modifiedCount) throw stale();
        },
      });
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const after = await this.find(user, id);
      if (!after.issued || after.version !== version + 1) throw error;
    }
    return this.get(user, id);
  }
}
