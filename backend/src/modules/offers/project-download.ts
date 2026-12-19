import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import { allPrices, estimatedPrice, projectTotal, thumbnails } from './project-export-data';
import type { OfferBackgroundsService } from './offer-backgrounds.service';
import type { OfferProjectsService } from './offer-projects.service';
import { projectClientExcel, projectExcel, projectPdf, type ProjectExport } from './project-export';
import { readProjectFiles } from './project-files';
import { clientSku, type SavedLine } from './project-match';
import { projectTerms } from './project-approval';
import { projectZip } from './project-zip';
import { issuedLine, type IssueSnapshot } from './project-issue';

export const exportTypes = ['excel', 'pdf', 'preview-excel', 'preview-pdf', 'client-excel', 'client-pdf'] as const;
export type ExportType = typeof exportTypes[number];
type Db = NonNullable<Connection['db']>;
type View = Awaited<ReturnType<OfferProjectsService['get']>> & { issueSnapshots?: IssueSnapshot[] };
type Company = View['companies'][number];

const changed = () => new ConflictException('КП изменилось или удалено. Сверьте данные с исходным КП перед выгрузкой');

// Из сверенного проекта наружу уходит только пара своей фирмы. Для ZIP проверяем весь выпуск одним чтением.
async function verifyIssued(db: Db, project: View, saved: SavedLine[], firms: Company[], legacyExcel = false) {
  const pack = project.issued;
  if (!pack) throw new ConflictException('Сначала выпустите КП');
  if (pack.items.length !== project.companies.length ||
      new Set(pack.items.map(i => i.companyId)).size !== pack.items.length ||
      new Set(pack.items.map(i => i.id)).size !== pack.items.length ||
      new Set(pack.items.map(i => i.number)).size !== pack.items.length) throw changed();
  const current = await db.collection('commercialoffers').find({
    _id: { $in: pack.items.map(i => new Types.ObjectId(i.id)) },
    offerProjectId: new Types.ObjectId(project.id), deletedAt: null,
  }, { projection: {
    customer: 1, title: 1, companyId: 1, items: 1, status: 1, number: 1, total: 1, terms: 1, packId: 1,
    delivery: 1, objectName: 1, validUntil: 1, prepaymentPercent: 1, productionDays: 1, deliveryDays: 1,
    vatMode: 1, vatRate: 1, bg1Id: 1, bg2Id: 1,
  } }).toArray();
  return firms.map(firm => {
    const offer = pack.items.find(i => i.companyId === firm.companyId);
    const card = current.find(c => String(c._id) === offer?.id);
    const snapshot = project.issueSnapshots?.find(s => s.companyId === firm.companyId);
    const legacy = legacyExcel && !firm.template && !project.issueSnapshots;
    if (!legacy && (!project.ready || !firm.approved || !firm.template || !project.lines.length)) {
      throw new ConflictException('Для клиентских файлов требуется согласованный выпуск КП');
    }
    // При первой копии одиночного КП copyMany присваивает исходной карточке группу.
    const regrouped = pack.items.length === 1 && pack.packId === null && /^[a-f0-9]{24}$/.test(card?.packId ?? '');
    if (!offer?.number || !card || card.status === 'cancelled' || String(card.companyId) !== firm.companyId ||
        card.number !== offer.number || card.total !== firm.total ||
        (!legacy && (((card.packId ?? null) !== pack.packId && !regrouped) || !snapshot?.first?.jpeg || !snapshot.next ||
          snapshot.vatMode !== (card.vatMode ?? null) || snapshot.vatRate !== (card.vatRate ?? null) ||
          snapshot.bg1Id !== (card.bg1Id ?? null) || snapshot.bg2Id !== (card.bg2Id ?? null))) ||
        (firm.template && ((card.terms ?? '') !== projectTerms(firm.template) || card.delivery || card.objectName ||
          card.validUntil || card.prepaymentPercent != null || card.productionDays != null || card.deliveryDays != null)) ||
        card.customer !== project.customer || card.title !== project.title || card.items?.length !== saved.length ||
        saved.some((l, k) => {
          const i = card.items[k];
          if (l.basePrice == null || !l.image || !l.productId || !l.confirmedSku || l.review) return true;
          const expected = issuedLine(l, firm.markupPct);
          return !i || i.scopeState === 'excluded' || i.productName !== expected.productName || (i.productSku ?? '') !== (expected.productSku ?? '') || String(i.productId) !== expected.productId ||
            i.quantity !== expected.quantity || i.unit !== expected.unit || i.description !== expected.description || i.color || i.size || i.photoUrl ||
            i.projectPhoto?.sha !== l.image.sha || i.unitPrice !== expected.unitPrice || i.total !== projectTotal(expected.unitPrice, expected.quantity);
        })) throw changed();
    return { ...firm, name: snapshot?.name ?? firm.name, number: legacy ? undefined : offer.number };
  });
}

async function prepare(db: Db, project: View, saved: SavedLine[], internal: boolean, pdfFirms: Company[] = []) {
  const snapshots = new Map<string, IssueSnapshot>();
  const files = saved.flatMap(l => l.image ? [l.image] : []);
  if (project.issued) for (const firm of pdfFirms) {
    if (!firm.template) continue;
    const snapshot = project.issueSnapshots?.find(s => s.companyId === firm.companyId);
    if (!snapshot?.first?.jpeg || !snapshot.next) throw changed();
    files.push(snapshot.first.jpeg);
    if (snapshot.next.jpeg) files.push(snapshot.next.jpeg);
    snapshots.set(firm.companyId, snapshot);
  }
  const images = await readProjectFiles(db, files);
  const input: ProjectExport = {
    title: project.title, revision: project.revision, customer: project.customer,
    issues: internal ? project.issues : [], companies: internal ? project.companies : [], lines: [],
  };
  for (const [k, l] of project.lines.entries()) {
    const file = saved[k].image;
    input.lines.push({
      sourceNo: l.sourceNo, sourceKey: internal ? l.sourceKey : undefined, name: l.name, description: l.description,
      unit: l.unit, quantity: l.quantity, article: internal ? l.article : clientSku(saved[k]),
      basePrice: l.basePrice, markupPct: l.markupPct, priceSource: internal ? l.priceSource : '',
      priceUrl: internal ? l.priceUrl : '', review: internal ? l.review : '', issues: internal ? l.issues : [],
      estimated: !project.issued && estimatedPrice(l),
      image: file ? images.get(file.id) : undefined,
    });
  }
  return { input, images, snapshots };
}

async function companyPdf(bgs: OfferBackgroundsService, input: ProjectExport, companyId: string,
  { images, snapshots }: Awaited<ReturnType<typeof prepare>>) {
  const snapshot = snapshots.get(companyId);
  if (snapshot) {
    const page = (p: IssueSnapshot['first']) => ({ ...p, jpeg: p.jpeg ? images.get(p.jpeg.id) : null });
    return projectPdf(input, true, { first: page(snapshot.first), next: page(snapshot.next) });
  }
  const company = new Types.ObjectId(companyId);
  const [first, next] = await Promise.all([bgs.resolveForPack(1, null, company), bgs.resolveForPack(2, null, company)]);
  if (!first.jpeg) throw new ConflictException('Не удалось прочитать бланк выбранной фирмы');
  return projectPdf(input, true, { first, next });
}

export async function createExport(db: Db, bgs: OfferBackgroundsService,
  project: View, saved: SavedLine[], kind: ExportType, companyId?: string) {
  const internal = kind === 'excel' || kind === 'pdf';
  if (internal) {
    const { input } = await prepare(db, project, saved, true);
    return kind === 'excel' ? projectExcel(input) : projectPdf(input);
  }
  const selected = project.companies.filter(c => c.companyId === companyId);
  if (selected.length !== 1) throw new BadRequestException('Выберите фирму для КП');
  const draft = kind === 'preview-excel' || kind === 'preview-pdf';
  const companies = draft ? selected : await verifyIssued(db, project, saved, selected, kind === 'client-excel');
  const pdf = kind.endsWith('pdf');
  const common = await prepare(db, project, saved, false, pdf ? selected : []);
  const input = { ...common.input, companies };
  return pdf ? companyPdf(bgs, input, selected[0].companyId, common) : projectClientExcel(input, draft);
}

export async function createProjectZip(db: Db, bgs: OfferBackgroundsService, project: View, saved: SavedLine[]) {
  const selected = project.companies;
  if (!selected.length || new Set(selected.map(f => f.companyId)).size !== selected.length) {
    throw new BadRequestException('Выберите фирмы для КП без повторов');
  }
  const firms = project.issued ? await verifyIssued(db, project, saved, selected) : selected;
  const common = await prepare(db, project, saved, false, selected);
  // Один комплект миниатюр на весь архив, без повторного чтения или декодирования оригиналов.
  common.input.previews = await thumbnails(common.input);
  return projectZip(firms, allPrices(common.input), async firm => {
    const input = { ...common.input, companies: [firm] };
    return {
      pdf: await companyPdf(bgs, input, firm.companyId, common),
      xlsx: await projectClientExcel(input, !project.issued),
    };
  });
}
