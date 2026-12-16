import { BadRequestException } from '@nestjs/common';
import type { Connection, ClientSession } from 'mongoose';
import { skuKey } from '../../common/text/search-norm';
import type { ProjectLine } from './project.dto';
import type { ProjectFile } from './project-files';

type Card = { id: string; sku: string; name: string };
type Source = Omit<ProjectLine, 'productId'> & { sourceNo: string; article: string; image: ProjectFile | null };
export type SavedLine = Source & { productId: string | null; confirmedSku: string; confirmedName: string };
const title = (s: string) => s.trim().toLowerCase().replace(/\s+/gu, ' ');

export function editLine(before: SavedLine, patch: ProjectLine): SavedLine {
  if (patch.sourceKey !== before.sourceKey) throw new BadRequestException('Изменились порядок или ключи строк');
  const priceUrl = patch.priceUrl.trim();
  if (priceUrl) {
    let url: URL | undefined;
    try { url = new URL(priceUrl); } catch { /* проверка ниже */ }
    if (!url || !/^https?:\/\/[^/\\\s]/i.test(priceUrl) || /[\s\\]/.test(priceUrl) || url.username || url.password) {
      throw new BadRequestException('Проверьте ссылку на цену в строке ' + before.sourceNo);
    }
  }
  const edits = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
  if (Object.values(edits).some(v => typeof v === 'string' && /[\p{Cs}\p{Cc}]/u.test(v.replace(/[\n\r\t]/g, '')))) {
    throw new BadRequestException('Недопустимый символ в строке ' + before.sourceNo);
  }
  const same = before.productId === patch.productId;
  return { ...before, ...edits, confirmedSku: same ? before.confirmedSku : '', confirmedName: same ? before.confirmedName : '' };
}

// Берём только идентификаторы, названия и коды витрины. Равный номер в ведомости не означает одинаковое изделие.
export async function projectCatalog(db: NonNullable<Connection['db']>, session?: ClientSession) {
  const rows = await db.collection('products').find({ deletedAt: null }, { projection: { name: 1, sku: 1 }, session }).toArray();
  const byId = new Map<string, Card>(), bySku = new Map<string, Card[]>(), byName = new Map<string, Card[]>();
  function add(map: Map<string, Card[]>, key: string, c: Card) {
    const group = map.get(key) ?? [];
    group.push(c);
    map.set(key, group);
  }
  for (const p of rows) {
    const card = { id: String(p._id), name: String(p.name || '').trim(), sku: String(p.sku || '').trim() };
    if (!card.sku || !card.name) continue;
    byId.set(card.id, card);
    add(bySku, skuKey(card.sku), card);
    add(byName, title(card.name), card);
  }
  function select(l: Source, productId: string | null): SavedLine {
    const card = productId ? byId.get(productId) : undefined;
    if (productId && (!card || card.sku.length > 100 || bySku.get(skuKey(card.sku))?.length !== 1 ||
        (l.article && skuKey(l.article) !== skuKey(card.sku)))) {
      throw new BadRequestException('Строка ' + l.sourceNo + ' — проверьте артикул, дубли и доступность изделия');
    }
    return { ...l, productId, confirmedSku: card?.sku || '', confirmedName: card?.name || '' };
  }
  return {
    initial(l: Source) {
      const hits = bySku.get(skuKey(l.article));
      const match = hits?.length === 1 && title(hits[0].name) === title(l.name) ? hits[0] : null;
      return select(l, match?.id ?? null);
    },
    save(l: SavedLine) {
      const next = select(l, l.productId);
      if (l.confirmedSku && (l.confirmedSku !== next.confirmedSku || l.confirmedName !== next.confirmedName)) {
        throw new BadRequestException('Изделие изменилось. Снимите привязку и выберите его заново');
      }
      return next;
    },
    describe(l: SavedLine, frozen = false) {
      const { confirmedSku, confirmedName, image, ...fields } = l;
      const issues: string[] = [];
      const current = byId.get(l.productId || '');
      if (!l.productId) issues.push('Выберите изделие из реестра');
      else if (!frozen && (!current || current.sku !== confirmedSku || current.name !== confirmedName ||
          bySku.get(skuKey(confirmedSku))?.length !== 1)) issues.push('Проверьте изменившуюся карточку или дубль артикула');
      if (!image) issues.push('Нет фото');
      if (!l.description) issues.push('Нет характеристик');
      if (!l.basePrice) issues.push('Нет цены');
      if (l.review) issues.push('Требуется сверка');
      const candidates = [...new Set([...(current ? [current] : []), ...(bySku.get(skuKey(l.article)) || []), ...(byName.get(title(l.name)) || [])])].slice(0, 10);
      return { ...fields, article: confirmedSku || l.article, image: image ? 'image' : '', candidates, issues };
    },
  };
}
