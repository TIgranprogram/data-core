import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession, type Connection } from 'mongoose';
import type { OfferBackgroundsService, ResolvedBg } from './offer-backgrounds.service';
import { projectPrice } from './project-export-data';
import { clientSku, type SavedLine } from './project-match';
import { projectFileBatch, type ProjectFile } from './project-files';

export interface ProjectIssue {
  projectId: string;
  layouts: Map<string, import('./project-template').ProjectTemplate['layout']>;
  photos: ProjectFile[];
  terms: Map<string, string>;
  save(session: ClientSession, record: IssuedPack): Promise<void>;
}
export type IssuedPack = { packId: string | null; items: { id: string; companyId: string; number: string }[] };

type PrintedPage = Omit<ResolvedBg, 'jpeg'> & { jpeg: ProjectFile | null };
export type IssueSnapshot = {
  companyId: string; name: string; first: PrintedPage; next: PrintedPage;
  vatMode: string | null; vatRate: number | null; bg1Id: string | null; bg2Id: string | null;
};

// Читаем бланки до транзакции. В транзакции сохраняем именно эти байты и реквизиты созданных карточек.
export async function prepareIssueSnapshots(bgs: OfferBackgroundsService, firms: { companyId: string; name: string }[]) {
  const batch = projectFileBatch();
  const pages: Pick<IssueSnapshot, 'companyId' | 'name' | 'first' | 'next'>[] = [];
  const page = (companyId: string, { jpeg, textTop, textBottom }: ResolvedBg) => ({ jpeg: jpeg ? batch.add(jpeg, companyId) : null, textTop, textBottom });
  for (const { companyId, name } of firms) {
    const company = new Types.ObjectId(companyId);
    const [first, next] = await Promise.all([bgs.resolveForPack(1, null, company), bgs.resolveForPack(2, null, company)]);
    if (!first.jpeg?.length) throw new ConflictException('Проверьте доступность бланка выбранной фирмы');
    pages.push({ companyId, name, first: page(companyId, first), next: page(companyId, next) });
  }
  return async (db: NonNullable<Connection['db']>, session: ClientSession, projectId: Types.ObjectId,
    pack: IssuedPack): Promise<IssueSnapshot[]> => {
    const cards = await db.collection('commercialoffers').find({
      _id: { $in: pack.items.map(i => new Types.ObjectId(i.id)) }, offerProjectId: projectId, deletedAt: null,
    }, { session, projection: { companyId: 1, number: 1, vatMode: 1, vatRate: 1, bg1Id: 1, bg2Id: 1 } }).toArray();
    const snapshots = pages.map(firm => {
      const item = pack.items.find(i => i.companyId === firm.companyId);
      const card = cards.find(c => String(c._id) === item?.id);
      if (!item || !card || String(card.companyId) !== firm.companyId || item.number !== card.number) {
        throw new ConflictException('Не удалось сверить созданную карточку КП');
      }
      return { ...firm, vatMode: card.vatMode ?? null, vatRate: card.vatRate ?? null,
        bg1Id: card.bg1Id ?? null, bg2Id: card.bg2Id ?? null };
    });
    await batch.write(db, session);
    return snapshots;
  };
}

// В карточку с номером переносим только клиентские поля. Исходная цена и заметки остаются в ТЗ.
export function issuedLine(line: SavedLine, companyPct = 0) {
  if (!!line.productId !== !!line.confirmedSku || line.basePrice == null) throw new ConflictException('Проверьте изделие и цену в КП');
  return {
    productId: line.productId || undefined, productName: line.name, productSku: clientSku(line) || undefined,
    description: line.description, unit: line.unit, quantity: line.quantity,
    unitPrice: projectPrice(line.basePrice, line.markupPct, companyPct),
  };
}
