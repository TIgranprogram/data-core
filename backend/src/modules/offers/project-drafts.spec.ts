import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';
import { deleteRoleSections, setRoleSections } from '../../common/app-sections';
import { bindDrafts, draftPlan, requireDraftAccess } from './project-drafts';
import { clientSku, editLine, projectCatalog, type SavedLine } from './project-match';
import type { DraftProduct } from './project-draft-match';

describe('C350 · выбор строк КП', () => {
  const user = { id: 'manager', username: 'Ирина', role: 'manager' };
  const id = new Types.ObjectId();
  const line: SavedLine = {
    sourceKey: 'item-2', sourceNo: '9', article: '', name: 'Павильон', description: 'Алюминий 3 мм',
    image: { id: 'img', sha: 'a', size: 12 }, unit: 'шт', quantity: 1, productId: null, confirmedName: '', confirmedSku: '',
    basePrice: 920, markupPct: 12, priceSource: 'Закупка', priceUrl: '', review: 'АНАЛОГ · закрыто',
  };
  const target = { _id: new Types.ObjectId(), name: line.name, description: line.description, unit: line.unit, sku: 'ПАВ-71' };
  function catalog(products: DraftProduct[]) {
    const find = jest.fn((query: { status?: { $ne: string } }) => ({
      toArray: async () => products.filter(p => !query.status || p.status !== query.status.$ne),
    }));
    const db = { collection: () => ({ find }) } as unknown as Parameters<typeof draftPlan>[0];
    return { db, find };
  }
  it('не привязывает архив при импорте и вручную, сохраняет снимок выпущенной строки', async () => {
    const source = { ...line, article: target.sku, review: '' };
    const active = await projectCatalog(catalog([target]).db);
    const free = active.initial(source);
    expect(free.productId).toBeNull();
    expect(active.describe(free)).toMatchObject({ issues: [], candidates: [{ sku: target.sku }] });
    const previous = active.save({ ...free, productId: String(target._id) });
    expect(previous.productId).toBe(String(target._id));
    const registry = await projectCatalog(catalog([{ ...target, status: 'archived' }]).db);
    const imported = registry.initial(source);
    expect(imported.productId).toBeNull();
    expect(registry.describe(imported).candidates).toEqual([]);
    expect(() => registry.save({ ...imported, productId: previous.productId })).toThrow('доступность изделия');
    expect(registry.describe(previous).issues).toContain('Проверьте изменившуюся карточку или дубль артикула');
    expect(registry.describe(previous, true)).toMatchObject({ productId: previous.productId, article: target.sku, issues: [] });
  });

  it.each(['active', 'draft'])('архивный дубль не блокирует доступное изделие %s', async status => {
    const registry = await projectCatalog(catalog([
      { ...target, _id: new Types.ObjectId(), status: 'archived' }, { ...target, status },
    ]).db);
    expect(registry.save({ ...line, productId: String(target._id), article: target.sku }).productId).toBe(String(target._id));
  });

  it('сохраняет происхождение кода и пересчитывает при ручном выборе и повторной привязке', async () => {
    const sku = 'КП-0123456789ABCDEF';
    const draftIdentity = '0123456789abcdef'.repeat(4);
    const registry = await projectCatalog(catalog([{ ...target, sku, draftIdentity }]).db);
    const bound = registry.save({ ...line, productId: String(target._id) });
    expect(bound.confirmedSku).toBe(sku);
    expect(clientSku(registry.save(bound))).toBe('');
    expect(registry.describe(bound).article).toBe(sku);
    const detached = registry.save(editLine(bound, { ...line, productId: null }));
    expect(detached.internalDraftSku).toBeUndefined();
    expect(clientSku(registry.save(editLine(detached, { ...line, productId: String(target._id) })))).toBe('');
    const real = await projectCatalog(catalog([{ ...target, sku }]).db);
    expect(clientSku(real.save({ ...line, productId: String(target._id) }))).toBe(sku);
    const updated = await projectCatalog(catalog([{ ...target, draftIdentity }]).db);
    expect(clientSku(updated.save({ ...detached, productId: String(target._id) }))).toBe(target.sku);
  });

  it('пользователь с правами только одной стороны или с ограничением по фирме не может менять каталог', () => {
    try {
      for (const section of ['products', 'offers']) {
        setRoleSections(user.role, [section]);
        expect(() => requireDraftAccess(user)).toThrow(ForbiddenException);
      }
      setRoleSections(user.role, ['products', 'offers']);
      expect(() => requireDraftAccess(user)).not.toThrow();
      expect(() => requireDraftAccess({ ...user, keyScope: { access: 'read' } })).toThrow(ForbiddenException);
      expect(() => requireDraftAccess({ ...user, organizationId: String(id) })).toThrow(ForbiddenException);
      expect(() => requireDraftAccess({ ...user, isOwner: true, role: 'user' })).not.toThrow();
    } finally { deleteRoleSections(user.role); }
  });

  it('замена карточки, версии или КП требует нового просмотра даже при том же артикуле', async () => {
    const { db } = catalog([target]);
    const preview = await draftPlan(db, id, 2, [line]);
    expect(preview.plan[0].action).toBe('link');
    expect((await draftPlan(db, id, 3, [line])).planHash).not.toBe(preview.planHash);
    expect((await draftPlan(db, new Types.ObjectId(), 2, [line])).planHash).not.toBe(preview.planHash);
    const changed = catalog([{ ...target, _id: new Types.ObjectId() }]);
    const session = {} as ClientSession;
    await expect(bindDrafts(changed.db, session, id, [line], {
      version: 2, planHash: preview.planHash, sourceKeys: [line.sourceKey],
    })).rejects.toThrow(ConflictException);
    expect(changed.find).toHaveBeenCalledWith({}, expect.objectContaining({ session }));
  });

  it('не создаёт код и не подменяет свободную строку привязкой', async () => {
    const { db } = catalog([]);
    const { plan, planHash } = await draftPlan(db, id, 1, [line]);
    expect(plan[0].action).toBe('review');
    expect(plan[0].sku).toBeUndefined();
    await expect(bindDrafts(catalog([target]).db, {} as ClientSession, id, [line], {
      version: 1, planHash, sourceKeys: [line.sourceKey],
    })).rejects.toThrow(ConflictException);
  });

  it('старый маршрут возвращает конфликт до записи при попытке создания', async () => {
    const { db } = catalog([]);
    const { planHash } = await draftPlan(db, id, 1, [line]);
    await expect(bindDrafts(db, {} as ClientSession, id, [line], {
      version: 1, planHash, sourceKeys: [line.sourceKey],
    })).rejects.toThrow(ConflictException);
  });
});
