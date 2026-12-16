import { OfferBackgroundsService } from './offer-backgrounds.service';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createHash } from 'crypto';
import { Types, type Connection } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { oid } from '../../common/list-query';
import { OffersService } from './offers.service';
import { parseOfferProject } from './project-import';
import { projectPrice, projectTotal } from './project-export-data';
import { createExport, type ExportType } from './project-download';
import { prepareProjectFiles, readProjectFile, readProjectFiles, type ProjectFile } from './project-files';
import { editLine, projectCatalog, type SavedLine } from './project-match';
import type { IssuedPack } from './project-issue';
import type { ProjectCompany, ProjectEdit } from './project.dto';

type Actor = AuthenticatedUser;
type Project = {
  _id: Types.ObjectId; scope: string; createdAt: Date; createdBy: string; updatedBy: string;
  projectKey: string; revision: number; title: string; customer: string; digest: string;
  lines: SavedLine[]; documents: (ProjectFile & { name: string })[]; archive: ProjectFile;
  companies: ProjectCompany[]; version: number; issued?: IssuedPack;
};
const scopeOf = (user: Actor) => user.organizationId || '';
const stale = () => new ConflictException('Проект изменился. Откройте свежую версию перед продолжением');

@Injectable()
export class OfferProjectsService {
  constructor(@InjectConnection() private readonly connection: Connection, private readonly offers: OffersService, private readonly bgs: OfferBackgroundsService) {}
  private get db() { return this.connection.db!; }
  private get projects() { return this.db.collection<Project>('offerprojects'); }

  async list(user: Actor, projectKey?: string) {
    if (projectKey !== undefined && (typeof projectKey !== 'string' || !projectKey.trim() || projectKey.length > 128)) {
      throw new BadRequestException('Укажите ключ проекта');
    }
    const items = await this.projects.aggregate([
      { $match: { scope: scopeOf(user), ...(projectKey ? { projectKey } : {}) } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $project: { _id: 0, id: { $toString: '$_id' }, title: 1, projectKey: 1, revision: 1, version: 1, createdAt: 1, lineCount: { $size: '$lines' } } },
    ]).toArray();
    return { items, total: items.length, page: 1, limit: items.length };
  }

  private async find(user: Actor, id: string) {
    const row = await this.projects.findOne({ _id: oid(id, 'проекта'), scope: scopeOf(user) });
    if (!row) throw new NotFoundException('Проект КП не найден');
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
      return { ...await this.describe(before), repeated: true, created: false };
    };
    if (await this.projects.findOne({ _id }, { projection: { _id: 1 } })) return replay();
    const catalog = await projectCatalog(this.db);
    const record: Project = {
      _id, scope, projectKey: src.projectKey, revision: src.revision, title: src.title, version: 1,
      createdBy: user.id, updatedBy: user.id, createdAt: new Date(), digest: files.digest,
      customer: '', companies: [], lines: files.lines.map(catalog.initial), documents: files.documents, archive: files.archive,
    };
    const view = await this.describe(record, catalog);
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

  private async describe(row: Project, provided?: Awaited<ReturnType<typeof projectCatalog>>) {
    const catalog = provided ?? await projectCatalog(this.db);
    const lines = row.lines.map(l => catalog.describe(l, !!row.issued));
    const firms = (await this.offers.companies()).items;
    const issues: string[] = [];
    if (!row.customer.trim()) issues.push('Укажите заказчика');
    if (!row.companies.length) issues.push('Выберите фирму');
    const companies = row.companies.map(f => {
      const firm = firms.find(c => c.id === f.companyId);
      if (!firm || (row.scope && row.scope !== f.companyId)) throw new BadRequestException('Недоступная фирма КП');
      if (!firm.hasBlank) issues.push('Нет бланка фирмы ' + firm.name);
      return { ...f, name: firm.name };
    });
    for (const f of companies.length ? companies : [{ markupPct: 0 }]) {
      let sum = 0;
      for (const line of lines) if (line.basePrice !== null) {
        const price = projectPrice(line.basePrice, line.markupPct, f.markupPct);
        const part = Math.round(projectTotal(price, line.quantity) * 100);
        sum += part;
        if (part <= 0 || !Number.isSafeInteger(sum) || sum > 999999999999999) {
          throw new BadRequestException('Проверьте точность цены и суммы в строке ' + line.sourceNo);
        }
      }
    }
    const { projectKey, title, revision, version, customer, createdAt, issued } = row;
    return {
      id: String(row._id), projectKey, title, revision, version, customer, createdAt, issued, companies, lines, issues,
      ready: !issues.length && lines.every(l => !l.issues.length),
      documents: row.documents.map(({ name }, index) => ({ name, index })),
    };
  }

  async get(user: Actor, id: string) {
    return this.describe(await this.find(user, id));
  }

  async save(user: Actor, id: string, dto: ProjectEdit) {
    const row = await this.find(user, id);
    if (row.issued || row.version !== dto.version) throw stale();
    if (row.lines.length !== dto.lines.length) throw new BadRequestException('Сохраните все строки проекта');
    if (new Set(dto.companies.map(c => c.companyId)).size !== dto.companies.length) throw new BadRequestException('Фирма выбрана дважды');
    const catalog = await projectCatalog(this.db);
    const lines = row.lines.map((l, i) => catalog.save(editLine(l, dto.lines[i])));
    const changes = { customer: dto.customer.trim(), companies: dto.companies, lines, updatedBy: user.id, version: row.version + 1 };
    const view = await this.describe({ ...row, ...changes }, catalog);
    const result = await this.projects.updateOne({ _id: row._id, scope: row.scope, version: row.version, issued: { $exists: false } }, { $set: changes });
    if (!result.modifiedCount) throw stale();
    return view;
  }

  async file(user: Actor, id: string, kind: 'original' | 'images' | 'documents', index: number) {
    const row = await this.find(user, id);
    const doc = row.documents[index];
    const file = kind === 'original' ? row.archive : kind === 'images' ? row.lines[index]?.image : doc;
    if (!file) throw new NotFoundException('Нет такого файла проекта');
    const name = kind === 'original' ? 'project.zip' : kind === 'images' ? 'image.jpg' : doc.name;
    return { bytes: await readProjectFile(this.db, file), name };
  }

  async download(user: Actor, id: string, kind: ExportType, version: number, companyId?: string) {
    const row = await this.find(user, id);
    if (row.version !== version) throw stale();
    const view = await this.describe(row);
    return createExport(this.db, this.bgs, view, row.lines, kind, companyId);
  }

  async issue(user: Actor, id: string, version: number) {
    const row = await this.find(user, id);
    if (row.issued && (version === row.version - 1 || version === row.version)) return this.describe(row);
    if (row.version !== version) throw stale();
    const view = await this.describe(row);
    if (!view.ready) throw new ConflictException('Сначала заполните пропуски и проверьте все строки');
    for (const f of row.companies) {
      const blank = await this.bgs.resolveForPack(1, null, new Types.ObjectId(f.companyId));
      if (!blank.jpeg) throw new ConflictException('Проверьте доступность бланка выбранной фирмы');
    }
    await readProjectFiles(this.db, row.lines.map(l => l.image!));
    try {
      await this.offers.createPack({
        customer: row.customer, title: row.title,
        companies: row.companies.map(f => ({ companyId: f.companyId, markupPercent: f.markupPct })),
        items: row.lines.map(l => ({
          productId: l.productId!, productName: l.name, productSku: l.confirmedSku, description: l.description,
          unit: l.unit, quantity: l.quantity, unitPrice: projectPrice(l.basePrice!, l.markupPct, 0),
        })),
      }, user, {
        projectId: id, photos: row.lines.map(l => l.image!),
        save: async (session, issued) => {
          const catalog = await projectCatalog(this.db, session);
          row.lines.forEach(catalog.save);
          const result = await this.projects.updateOne({ _id: row._id, scope: row.scope, version, issued: { $exists: false } },
            { $set: { issued, updatedBy: user.id }, $inc: { version: 1 } }, { session });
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
