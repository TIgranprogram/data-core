import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import { estimatedPrice, projectPrice, projectTotal } from './project-export-data';
import type { OfferBackgroundsService } from './offer-backgrounds.service';
import type { OfferProjectsService } from './offer-projects.service';
import { projectClientExcel, projectExcel, projectPdf, type ProjectExport } from './project-export';
import { readProjectFiles } from './project-files';
import type { SavedLine } from './project-match';

export const exportTypes = ['excel', 'pdf', 'preview-excel', 'preview-pdf', 'client-excel'] as const;
export type ExportType = typeof exportTypes[number];

export async function createExport(db: NonNullable<Connection['db']>, bgs: OfferBackgroundsService,
  project: Awaited<ReturnType<OfferProjectsService['get']>>, saved: SavedLine[], kind: ExportType, companyId?: string) {
  const internal = kind === 'excel' || kind === 'pdf';
  if (kind === 'client-excel' && !project.issued) throw new ConflictException('Сначала выпустите КП');
  const companies = internal ? project.companies : project.companies.filter(c => c.companyId === companyId);
  if (!internal && companies.length !== 1) throw new BadRequestException('Выберите фирму проекта');
  if (kind === 'client-excel') {
    const offer = project.issued?.items.find(i => i.companyId === companyId);
    const current = offer && await db.collection('commercialoffers').findOne({
      _id: new Types.ObjectId(offer.id), offerProjectId: new Types.ObjectId(project.id), deletedAt: null,
    }, { projection: { customer: 1, title: 1, companyId: 1, items: 1, status: 1 } });
    if (!current || current.status === 'cancelled' || String(current.companyId) !== companyId ||
        current.customer !== project.customer || current.title !== project.title || current.items?.length !== saved.length ||
        saved.some((l, k) => {
          const i = current.items[k];
          const price = projectPrice(l.basePrice!, l.markupPct, companies[0].markupPct);
          return !i || i.productName !== l.name || i.productSku !== l.confirmedSku || String(i.productId) !== l.productId ||
            i.quantity !== l.quantity || i.unit !== l.unit || i.description !== l.description || i.color || i.size ||
            i.projectPhoto?.sha !== l.image?.sha || i.unitPrice !== price || i.total !== projectTotal(price, l.quantity);
        })) throw new ConflictException('КП изменилось или удалено. Сверьте его с проектом перед выгрузкой');
  }
  const input: ProjectExport = {
    title: project.title, revision: project.revision, customer: project.customer,
    issues: internal ? project.issues : [], companies, lines: [],
  };
  const images = await readProjectFiles(db, saved.flatMap(l => l.image ? [l.image] : []));
  for (const [k, l] of project.lines.entries()) {
    const file = saved[k].image;
    input.lines.push({
      sourceNo: l.sourceNo, sourceKey: internal ? l.sourceKey : undefined, name: l.name, description: l.description,
      unit: l.unit, quantity: l.quantity, article: internal ? l.article : saved[k].confirmedSku,
      basePrice: l.basePrice, markupPct: l.markupPct, priceSource: internal ? l.priceSource : '',
      priceUrl: internal ? l.priceUrl : '', review: internal ? l.review : '', issues: internal ? l.issues : [],
      estimated: !project.issued && estimatedPrice(l),
      image: file ? images.get(file.id) : undefined,
    });
  }
  switch (kind) {
    case 'excel': return projectExcel(input);
    case 'pdf': return projectPdf(input);
    case 'preview-pdf': {
      const company = new Types.ObjectId(companies[0].companyId);
      const [first, next] = await Promise.all([bgs.resolveForPack(1, null, company), bgs.resolveForPack(2, null, company)]);
      if (!first.jpeg) throw new ConflictException('Не удалось прочитать бланк выбранной фирмы');
      return projectPdf(input, true, { first, next });
    }
    default: return projectClientExcel(input, kind === 'preview-excel');
  }
}
