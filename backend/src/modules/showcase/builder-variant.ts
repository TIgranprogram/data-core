import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Connection, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { escapeRe, oid } from '../../common/list-query';
import { insertShowcaseProduct } from '../../common/product-owner-port';
import { lockBuilder } from '../../common/catalog/product-graph-lock';
import { buildVariantComposition } from './builder';
import { active, organization } from './builder-references';
import { bulkFingerprint } from './showcase-bulk-cas';
import { clean, type Doc } from './showcase-common';
import { uncheckedRows, variantDoc, variantSku } from './showcase-clone';

type Row = Record<string, unknown>;

/** Идентичность размещения задают часть и ссылка на карточку, а не случайный id новой строки. */
export function selectionHash(product: Row) {
  const links = new Map<string, string>();
  const composition = ((product.composition ?? []) as Row[]).map(({ _id, ...line }) => {
    delete line.sortOrder;
    const ref = String(line.lineType) + ':' + String(line.refId);
    links.set(String(_id), ref);
    const placements = ((line.placements ?? []) as Row[]).map((p): Row => ({
      ...p, alternativeIds: ((p.alternativeIds ?? []) as unknown[]).map(String).sort(),
    })).sort((a, b) => String(a.partRowId).localeCompare(String(b.partRowId)));
    return { ...line, placements, ref };
  }).sort((a, b) => a.ref.localeCompare(b.ref));
  const canonical = (rows: unknown) => uncheckedRows(rows).map(row => ({
    ...row, lineId: row.lineId ? links.get(String(row.lineId)) ?? row.lineId : null,
  }));
  const shape = { composition, parts: canonical(product.parts), workTypes: canonical(product.workTypes),
    dimensions: product.dimensions, colors: product.colors, sizes: product.sizes, ralCode: product.ralCode,
    facetValueIds: product.facetValueIds, categoryId: product.categoryId, unit: product.unit };
  return bulkFingerprint(shape, Object.keys(shape));
}

function response(doc: Row, repeated: boolean) {
  return { id: String(doc._id), sku: clean(doc.sku), name: clean(doc.name), repeated };
}

/** Сохраняется только согласованный выбор. Исходная карточка и общие сборки не записываются. */
export async function createBuilderVariant(connection: Connection, id: string, body: unknown, user?: AuthenticatedUser) {
  const db = connection.db!;
  const _id = oid(id, 'изделия');
  const products = db.collection<Doc>('products');
  const live = { ...active, ...organization(user) };
  const save = () => connection.transaction(async session => {
    await lockBuilder(db, session);
    const source = await products.findOne({ _id, ...live }, { session });
    if (!source) throw new NotFoundException('Изделие недоступно');
    const base = source.baseProductId
      ? await products.findOne({ _id: source.baseProductId as Types.ObjectId, ...live }, { session }) : source;
    if (!base) throw new NotFoundException('Основное изделие недоступно');
    const prefix = clean(base.sku);
    if (!prefix) throw new BadRequestException('Укажите артикул основного изделия');
    const { composition, parts } = await buildVariantComposition(db, source, body, session, user);
    const variant: Row = {
      ...variantDoc(source, base, ''), composition, productModuleIds: [],
      parts: uncheckedRows(parts), workTypes: uncheckedRows(source.workTypes),
      status: 'draft', listPrice: 0, costPrice: 0, basePrice: 0,
    };
    for (const key of ['organizationId', 'facetValueIds']) if (source[key] != null) variant[key] = source[key];
    const hash = selectionHash(variant);
    // Обратная замена в исполнении может вернуть ровно исходный состав.
    if (source.baseProductId && selectionHash(base) === hash) return response(base, true);
    // Сравниваем и текущее наполнение. Ранее созданный вариант могли изменить после его сохранения.
    const fields = ['sku', 'name', 'status', 'deletedAt', 'isActive', 'builderSelectionHash',
      'composition', 'parts', 'workTypes', 'dimensions', 'colors', 'sizes', 'ralCode', 'facetValueIds', 'categoryId', 'unit'];
    // У ранее заведённых вариантов нет метки конструктора. Их текущий состав сравниваем наравне с новыми.
    const family = products.find({ baseProductId: base._id, organizationId: source.organizationId ?? null },
      { session, projection: Object.fromEntries(fields.map(k => [k, 1])) }).batchSize(20);
    const matches: Doc[] = [];
    for await (const candidate of family) {
      if (candidate.builderSelectionHash === hash || selectionHash(candidate) === hash) matches.push(candidate);
      if (matches.length > 1) break;
    }
    if (matches.length) {
      const match = matches[0];
      if (matches.length !== 1 || match.deletedAt || match.isActive === false || match.status === 'archived'
          || selectionHash(match) !== hash) {
        throw new ConflictException('Сохранённый вариант изменён или недоступен. Проверьте варианты изделия.');
      }
      return response(match, true);
    }
    const taken = await products.find({ sku: new RegExp('^' + escapeRe(prefix) + '\\.[0-9]+$', 'i') },
      { session, projection: { sku: 1 } }).toArray();
    variant.sku = variantSku(prefix, taken.map(row => clean(row.sku)));
    variant.builderSelectionHash = hash;
    const { insertedId } = await insertShowcaseProduct(db, variant, session);
    return response({ ...variant, _id: insertedId }, false);
  });
  // Конкурирующее первое создание счётчика либо занятие артикула обычным редактором.
  for (let attempt = 0; ; attempt++) {
    try { return await save(); }
    catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      if (attempt >= 2) throw new ConflictException('Артикул варианта уже занят. Обновите карточку.');
    }
  }
}
