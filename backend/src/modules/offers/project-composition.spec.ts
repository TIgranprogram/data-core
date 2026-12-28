import { Types, type ClientSession } from 'mongoose';
import { compositionChanges, projectComposition } from './project-composition';

describe('C355 · снимок согласованного состава', () => {
  const product = new Types.ObjectId(), parent = new Types.ObjectId(), child = new Types.ObjectId();
  const part = new Types.ObjectId(), raw = new Types.ObjectId(), other = new Types.ObjectId();
  const session = {} as ClientSession;
  const lines = [
    { sourceNo: '9', productId: null },
    { sourceNo: '9', productId: String(product) },
    { sourceNo: '10', productId: String(other) },
  ];
  const link = (refId: Types.ObjectId, quantity = 1, lineType = 'module') => ({ refId, lineType, quantity, unit: 'шт' });

  function catalog(quantity = 2) {
    const products = [
      { _id: product, composition: [link(parent), link(child)] },
      { _id: other, composition: [] },
    ];
    const productmodules = [
      { _id: parent, composition: [link(child, quantity)] },
      { _id: child, materials: [{ materialId: part, quantity: 3 }] },
    ];
    const materials = [{ _id: part, composition: [link(raw, 4, 'material')] }, { _id: raw, composition: [] }];
    const docs = { products, productmodules, materials };
    const queries: string[] = [];
    const db = {
      collection(name: keyof typeof docs) {
        return {
          find(filter: { _id: { $in: Types.ObjectId[] }; deletedAt: null }, opts: { session: unknown }) {
            expect(opts.session).toBe(session);
            expect(filter.deletedAt).toBeNull();
            queries.push(name);
            return { toArray: async () => docs[name].filter(d => filter._id.$in.some(id => d._id.equals(id))) };
          },
        };
      },
    } as unknown as Parameters<typeof projectComposition>[0];
    return { ...docs, queries, snapshot: () => projectComposition(db, lines, session) };
  }

  it('читает общие узлы один раз, игнорирует порядок, идентификаторы строк и цену', async () => {
    const data = catalog();
    const before = await data.snapshot();
    expect(data.queries).toEqual(['products', 'productmodules', 'materials', 'materials']);
    data.products[0].composition.reverse();
    Object.assign(data.products[0].composition[0], { _id: new Types.ObjectId(), unitPriceOverride: 700 });
    expect(compositionChanges(lines, before, await data.snapshot(), true)).toEqual([]);
  });

  it('показывает затронутую строку даже при повторе номера, без служебных кодов и чужих количеств', async () => {
    const before = await catalog().snapshot(), after = await catalog(4).snapshot();
    const changes = compositionChanges(lines, before, after, true);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatch(/Строка 9 \(позиция 2\).*2 → 4.*заново/);
    expect(changes[0]).not.toContain(String(child));
    expect(compositionChanges(lines, before, after, false)[0]).not.toContain('2 → 4');
  });

  it('видит вложенную деталь старого модуля, замену, удаление и недоступность', async () => {
    const data = catalog(), before = await data.snapshot();
    const difference = async () => compositionChanges(lines, before, await data.snapshot(), true)[0];
    data.materials[0].composition[0].quantity = 8;
    expect(await difference()).toContain('4 → 8');
    data.materials[0].composition[0] = link(new Types.ObjectId(), 4, 'material');
    expect(await difference()).toContain('заменён');
    data.materials[0].composition = [];
    expect(await difference()).toContain('удалён');
    data.materials.length = 0;
    expect(await difference()).toContain('доступность');
  });

  it('читает прежние ссылки изделия, не зацикливается и требует снимок только для привязанных изделий', async () => {
    const data = catalog();
    Object.assign(data.products[0], { composition: [], productModuleIds: [parent] });
    data.productmodules[0].composition!.push(link(parent));
    const graph = await data.snapshot();
    expect(compositionChanges(lines, graph, graph, true)).toEqual([]);
    expect(compositionChanges(lines, undefined, graph, true)).toHaveLength(2);
    expect(compositionChanges([lines[0]], undefined, {}, true)).toEqual([]);
    expect(data.queries.filter(q => q === 'productmodules')).toHaveLength(2);
  });
});
