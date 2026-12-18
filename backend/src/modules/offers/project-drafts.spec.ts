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
    const find = jest.fn(() => ({ toArray: async () => products }));
    const db = { collection: () => ({ find }) } as unknown as Parameters<typeof draftPlan>[0];
    return { db, find };
  }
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

  it('замена карточки, версии или проекта требует нового просмотра даже при том же артикуле', async () => {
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

  it('не занимает похожий код даже в корзине, не подменяет создание привязкой', async () => {
    const { db } = catalog([]);
    const { plan, planHash } = await draftPlan(db, id, 1, [line]);
    expect(plan[0].action).toBe('create');
    const old = catalog([{ _id: new Types.ObjectId(), sku: plan[0].sku!.toLowerCase(), deletedAt: new Date() }]);
    expect((await draftPlan(old.db, id, 1, [line])).plan[0].action).toBe('review');
    await expect(bindDrafts(catalog([target]).db, {} as ClientSession, id, [line], {
      version: 1, planHash, sourceKeys: [line.sourceKey],
    })).rejects.toThrow(ConflictException);
  });

  it('останавливается до записи при потере снимка в хранилище', async () => {
    const { db } = catalog([]);
    const { planHash } = await draftPlan(db, id, 1, [line]);
    await expect(bindDrafts(db, {} as ClientSession, id, [line], {
      version: 1, planHash, sourceKeys: [line.sourceKey],
    })).rejects.toThrow('Файл проекта повреждён');
  });
});
