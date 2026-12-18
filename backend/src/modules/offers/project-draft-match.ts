import { createHash } from 'crypto';
import { normSearch, skuKey } from '../../common/text/search-norm';
import type { SavedLine } from './project-match';

export type DraftProduct = {
  _id: unknown; name?: string; sku?: string; description?: string; unit?: string;
  status?: string; deletedAt?: unknown; draftIdentity?: string;
};
export type DraftItem = {
  sourceKey: string; sourceNo: string; name: string; action: 'review' | 'create' | 'link' | 'bound';
  reason: string; sku?: string; productId?: string; identity?: string;
};

// Для привязки сохраняем различия в обозначениях, десятичных знаках и комплектации.
// Более широкое сравнение ниже может только остановить создание.
const exact = (s?: string) => String(s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
const unit = (s?: string) => exact(s).replace(/\.$/, '');
const loose = (s?: string) => normSearch(s).replace(/[^\p{L}\d]+/gu, '');
function features(p: Pick<DraftProduct, 'name' | 'description' | 'sku'>) {
  const name = loose(p.name);
  const words = new Set((normSearch(p.name).match(/[\p{L}\d]{3,}/gu) ?? []).map(w => w.slice(0, 5)));
  const description = loose(p.description);
  const model = loose(p.description?.match(/(?:^|\s)арт(?:икул)?\.?\s*[:№]?\s*([^\n,;]+)/iu)?.[1]);
  return { name, words, description, model, sku: loose(p.sku) };
}
type Features = ReturnType<typeof features>;
function similar(a: Features, b: Features) {
  if (a.name && b.name && (a.name.includes(b.name) || b.name.includes(a.name))) return true;
  if (a.description.length >= 12 && a.description === b.description) return true;
  if (a.model && (a.model === b.model || a.model === b.sku || b.name.includes(a.model))) return true;
  let common = 0;
  for (const w of a.words) if (b.words.has(w)) common++;
  return common > 0 && (common === Math.min(a.words.size, b.words.size) || common >= 2 && common * 2 >= Math.max(a.words.size, b.words.size));
}

export function planDrafts(lines: SavedLine[], products: DraftProduct[]): DraftItem[] {
  const catalog = products.map(p => ({ p, f: features(p) }));
  const rows = lines.map(l => features({ ...l, sku: l.article }));
  return lines.map((l, i): DraftItem => {
    const { sourceKey, sourceNo, name } = l;
    const base = { sourceKey, sourceNo, name };
    const stop = (reason: string): DraftItem => ({ ...base, action: 'review', reason });
    if (l.productId) return { ...base, action: 'bound', reason: 'Уже связано', sku: l.confirmedSku };
    if (!rows[i].name || !l.description.trim() || !l.unit.trim() || !l.image) return stop('Проверьте название, характеристики, единицу и фото');
    if (/кандидат|в карточке|сверить с реестром/iu.test(l.review)) return stop('В замечании есть ссылка на возможное изделие');
    if (/(?:подсвет|LED|светодиод)/iu.test(name + ' ' + l.description) &&
        !/(?:лента|подсветка|светильник|LED)[^\n]{0,40}\d+(?:[.,]\d+)?\s*(?:м(?!м)|шт)(?!\p{L})/iu.test(l.description)) {
      return stop('Уточните тип, длину или количество элементов подсветки');
    }
    const identity = createHash('sha256').update(JSON.stringify([rows[i].name, rows[i].description, unit(l.unit)])).digest('hex');
    const hits = catalog.filter(({ p, f }) => p.draftIdentity === identity || similar(rows[i], f) || similar(f, rows[i]) ||
      (l.article && skuKey(p.sku) === skuKey(l.article)));
    if (hits.length > 1) return stop('Несколько похожих карточек. Выберите изделие вручную');
    if (hits.length) {
      const { p } = hits[0];
      if (p.deletedAt || p.status === 'archived') return stop('Похожая карточка в архиве или корзине');
      if (!p.sku || !p.sku.trim() || p.sku.length > 100 || exact(p.name) !== exact(name) ||
          exact(p.description) !== exact(l.description) || unit(p.unit) !== unit(l.unit) ||
          (l.article && skuKey(l.article) !== skuKey(p.sku)) ||
          products.some(other => other !== p && skuKey(other.sku) === skuKey(p.sku))) {
        return stop('Есть похожее изделие. Сверьте исполнение и артикул');
      }
      return { ...base, action: 'link', productId: String(p._id), sku: p.sku, reason: 'Совпадают название, характеристики и единица' };
    }
    if (l.article) return stop('Уточните артикул из исходного документа');
    if (rows.some((r, j) => j !== i && (similar(rows[i], r) || similar(r, rows[i])))) return stop('В проекте есть похожая строка');
    return { ...base, action: 'create', identity, reason: 'Нет совпадений в каталоге' };
  });
}
