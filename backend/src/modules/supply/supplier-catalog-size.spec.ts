import { deleteRoleSections, setRoleSections } from '../../common/app-sections';
import { SupplyController } from './supply.controller';
import { Types } from 'mongoose';
import { scopeMatch, type StockScope } from '../../common/stock-scope';
import { SupplierCatalogService, materialRow } from './supplier-catalog.service';

const id = () => new Types.ObjectId();
const category = id(), hiddenCategory = id();
const scope: StockScope = {
  zones: [{ id: String(id()), categoryIds: new Set([String(category)]), noCategory: false, includeIds: new Set(), excludeIds: new Set() }],
  categoryIds: [String(category)], noCategory: false,
};
const material = { _id: id(), name: 'Соединитель', categoryId: category, unit: 'шт', organizationId: id(), notes: 'Служебное поле' };
const other = { ...material, _id: id(), categoryId: hiddenCategory, organizationId: id(), assortment: '99×77' };
const offer = { _id: id(), supplierId: id(), materialId: material._id, name: 'Предложение' };

// Выдаём только поля проекции. Проверку прямой ссылки выполняет штатный assertDocInScope.
function fixture(mat: Record<string, unknown>, visible = true) {
  const calls: { filter: unknown; projection: Record<string, number> }[] = [];
  const cursor = (rows: unknown[]) => {
    const cur = { sort: () => cur, skip: () => cur, limit: () => cur, toArray: async () => rows };
    return cur;
  };
  const collection = (name: string) => {
    if (name === 'supplieritems') return {
      find: () => cursor([offer]), countDocuments: async () => 1, distinct: async () => [],
      findOne: async () => ({ ...offer, materialId: mat._id }),
    };
    if (name === 'organizations') return { find: () => cursor([]) };
    if (name === 'storageitems') return { aggregate: () => cursor([]) };
    if (name !== 'materials') throw new Error('Лишнее чтение ' + name);
    return {
      findOne: async () => mat, countDocuments: async () => 1,
      aggregate: () => [{ _id: mat._id, name: mat.name, k: 'm' }],
      find(filter: unknown, { projection }: { projection?: Record<string, number> } = {}) {
        if (!projection) {
          expect(JSON.stringify(filter)).toContain(JSON.stringify(scopeMatch(scope)));
          return cursor([mat]);
        }
        calls.push({ filter, projection });
        if (projection.name && !visible) return cursor([]);
        return cursor([{ _id: mat._id, ...Object.fromEntries(Object.entries(mat).filter(([k]) => projection[k])) }]);
      },
    };
  };
  return { svc: new SupplierCatalogService({ db: { collection } } as never), calls };
}

describe('C366 · размер материала в прайсах', () => {
  it('карточки материала и предложения недоступны на скрытом складе', async () => {
    const { svc, calls } = fixture(other);
    await expect(svc.get('m:' + other._id, scope, true)).rejects.toMatchObject({ status: 403 });
    await expect(svc.get(String(offer._id), scope, true)).rejects.toMatchObject({ status: 403 });
    expect(calls.some(x => x.projection.name)).toBe(false);
  });

  it('без явного допуска размер отсутствует, при допуске отдаётся только текст', () => {
    const row = { ...material, assortment: ' 40×20 ', dimensions: [{ type: 'width', value: 40 }] };
    const plain = materialRow(row, 7);
    expect(plain).not.toHaveProperty('materialSize');
    expect(materialRow(row, 7, true)).toEqual({ ...plain, materialSize: '40×20' });
    expect(plain).not.toHaveProperty('organizationId');
    expect(plain).not.toHaveProperty('notes');
    expect(plain).not.toHaveProperty('dimensions');
  });

  it('устаревшие, удалённые и служебные строки не раскрывают размер', async () => {
    for (const fields of [{}, { assortment: '   ' }, { assortment: [42] }, { assortment: '40×20', materialKind: 'part' },
      { assortment: '40×20', isProfile: true }, { assortment: '40×20', deletedAt: new Date() }]) {
      const row = { ...material, ...fields };
      expect(materialRow(row, 0, true)).not.toHaveProperty('materialSize');
      const { svc } = fixture(row);
      expect(await svc.get(String(offer._id), scope, true)).not.toHaveProperty('materialSize');
    }
  });

  it('при повторном чтении предложения сохраняет ограничение склада и минимальную проекцию', async () => {
    const { svc, calls } = fixture({ ...material, assortment: '60×30' });
    const direct = await svc.get('m:' + material._id, scope, true);
    expect(direct).toMatchObject({ materialSize: '60×30' });
    const result = await svc.get(String(offer._id), scope, true);
    expect(result).toMatchObject({ materialId: String(material._id), materialSize: '60×30' });
    const read = calls.find(x => x.projection.name);
    expect(read?.filter).toMatchObject({ $and: expect.arrayContaining([scopeMatch(scope)]) });
    expect(read?.projection).toMatchObject({ assortment: 1 });
    expect(read?.projection).not.toHaveProperty('organizationId');
    expect(read?.projection).not.toHaveProperty('notes');
    expect(result).not.toHaveProperty('assortment');
    expect(result).not.toHaveProperty('organizationId');
  });

  it('без допуска карточка предложения не читает сортамент', async () => {
    const { svc, calls } = fixture({ ...material, assortment: '60×30' });
    expect(await svc.get(String(offer._id), scope)).not.toHaveProperty('materialSize');
    expect(calls.find(x => x.projection.name)?.projection).not.toHaveProperty('assortment');
  });

  it('список предложений и складских строк с фасетами и без них учитывает допуск', async () => {
    const { svc } = fixture({ ...material, assortment: '40×20' });
    for (const q of [{}, { view: 'all', supplierId: 'none' }, { view: 'all', supplierId: 'none', catalogFacets: '1' }]) {
      const shown = await svc.list(q, scope, true);
      expect(shown.items).toHaveLength(1);
      expect(shown.items[0]).toMatchObject({ materialId: String(material._id), materialSize: '40×20' });
      const hidden = await svc.list(q, scope);
      expect(hidden.items).toHaveLength(1);
      expect(hidden.items[0]).not.toHaveProperty('materialSize');
    }
  });

  it('скрывает предложение при уходе материала из доступного склада между чтениями', async () => {
    const { svc, calls } = fixture({ ...material, assortment: '40×20' }, false);
    expect((await svc.list({}, scope, true)).items).toEqual([]);
    await expect(svc.get(String(offer._id), scope, true)).rejects.toMatchObject({ status: 403 });
    expect(calls.find(x => x.projection.name)?.filter).toMatchObject({ $and: expect.arrayContaining([scopeMatch(scope)]) });
  });

  it('для двух фирм даже при доступе к складу не выдаёт размер своего, чужого и общего материала', async () => {
    const firms = [material.organizationId, other.organizationId];
    for (const organizationId of [...firms, null]) {
      const { svc } = fixture({ ...material, organizationId, assortment: '60×30' });
      const ctl = new SupplyController(null as never, null as never, svc, null as never, null as never);
      const admin = { id: String(id()), username: 'test', role: 'admin' };
      expect(await ctl.catalogItem(String(offer._id), scope, admin)).toMatchObject({ materialSize: '60×30' });
      for (const firm of firms) {
        const user = { ...admin, organizationId: String(firm) };
        const page = await ctl.catalogList({ showSize: '1' }, scope, user);
        expect(page.items).toHaveLength(1);
        for (const row of [...page.items, await ctl.catalogItem(String(offer._id), scope, user),
          await ctl.catalogItem('m:' + material._id, scope, user)]) {
          expect(row).not.toHaveProperty('materialSize');
          expect(row).not.toHaveProperty('organizationId');
          expect(row).not.toHaveProperty('assortment');
        }
      }
    }
  });

  it('допуск к размеру назначает контроллер, запрос не может его повысить', async () => {
    const list = jest.fn(), get = jest.fn();
    const ctl = new SupplyController(null as never, null as never, { list, get } as never, null as never, null as never);
    const user = { id: String(id()), username: 'test', role: 'c366-catalog' };
    const key = String(offer._id);
    const query = { showSize: '1' };
    try {
      setRoleSections(user.role, ['suppliercatalog']);
      for (const denied of [undefined, user, { ...user, role: '' }, { ...user, role: 'admin', keyScope: { access: 'full' as const } },
        { ...user, role: 'admin', organizationId: String(id()) }]) {
        await ctl.catalogList(query, scope, denied);
        await ctl.catalogItem(key, scope, denied);
        expect(list).toHaveBeenLastCalledWith(query, scope, false);
        expect(get).toHaveBeenLastCalledWith(key, scope, false);
      }
      setRoleSections(user.role, ['suppliercatalog', 'stock']);
      await ctl.catalogList(query, scope, user);
      await ctl.catalogItem(key, scope, user);
      expect(list).toHaveBeenLastCalledWith(query, scope, true);
      expect(get).toHaveBeenLastCalledWith(key, scope, true);
    } finally { deleteRoleSections(user.role); }
  });
});
