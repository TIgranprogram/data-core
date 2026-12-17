import { Types } from 'mongoose';
import { scopeOfZones } from '../../common/stock-scope';
import { StockSearchService } from './stock-search.service';
import { selectStockCatalog, stockCatalogDiameter, stockCatalogFacets, stockCatalogPipe, stockSearchMatcher, stockSearchTokens } from '../../common/catalog/catalog-selection';

const nut = { name: 'Стопорная гайка М10×1,25 ГОСТ 5927-70', typeName: 'Гайка стопорная' };
const bolt = { name: 'Болт шестигранный M10х30 DIN 933', dims: { length: 30 } };

describe('C318 — складские признаки', () => {
  const found = (search: string, ...fields: string[]) => stockSearchMatcher(stockSearchTokens(search))(fields);

  it.each(['гайка М10', 'М10 гайка', 'гайки м 10', 'M10 ГАЙК'])('находит разные порядки и формы: %s', (search) => {
    expect(found(search, nut.name)).toBe(true);
    expect(found(search, bolt.name)).toBe(false);
    expect(found(search, 'Гайка шестигранная М100 DIN 934')).toBe(false);
    expect(found(search, 'Гайка шестигранная М10,5 DIN 934')).toBe(false);
  });

  it.each(['M10 x 30', 'М 10 х 30,0', 'м10*30', 'М10×30'])('различает длину в %s', (search) => {
    expect(found(search, bolt.name)).toBe(true);
    expect(found(search, 'Болт M10×300')).toBe(false);
    expect(found(search, 'Болт M10×30,5')).toBe(false);
  });

  it('сохраняет фрагменты имени и артикула, точное дробное сечение и ГОСТ', () => {
    expect(found('cc-510 шестигр din', bolt.name, 'CC-510-AB')).toBe(true);
    expect(found('гост 5927 м10х1,25', nut.name)).toBe(true);
    expect(found('гост 5927 м10х1,25', 'Гайка M10 x 1.250 ГОСТ 5927-70')).toBe(true);
    expect(found('80х60х3', 'Труба 80 × 60 × 3, 6 м')).toBe(true);
    expect(found('80х60х3', 'Труба 80×60×30')).toBe(false);
    expect(found('М10 × 30 × 2 × 4', 'Болт М10×30×2×4')).toBe(true);
    expect(found('80 x 20 x 2 x 4', 'Труба 80×20×2×4')).toBe(true);
  });

  it('у гайки берёт шаг резьбы, у болта длину, настоящий тип имеет приоритет', () => {
    expect(stockCatalogFacets(nut)).toMatchObject({
      family: { id: 'nut' }, type: { id: 'гайка стопорная' }, thread: { id: 'M10' },
      pitch: { id: '1.25' }, standard: { id: 'ГОСТ 5927-70' },
    });
    expect(stockCatalogFacets(nut)).not.toHaveProperty('length');
    expect(stockCatalogFacets(bolt)).toMatchObject({ family: { id: 'bolt' }, length: { id: '30' }, standard: { id: 'DIN 933' } });
    expect(stockCatalogFacets(bolt)).not.toHaveProperty('pitch');
  });

  it('показывает конкурирующие семейства при выборе зависимых признаков и сохраняет только совместимое', () => {
    const data = [
      nut, bolt, { name: 'Болт мебельный M10х300 DIN 603' },
      { name: 'Шайба плоская М10 DIN 125' }, { name: 'Гайка М12 DIN 934' },
    ];
    const { rows, catalogFacets: facets } = selectStockCatalog(data, { family: 'bolt', thread: 'M10', length: '30', standard: 'DIN 933' }, true);
    expect(rows).toEqual([bolt]);
    expect(facets?.family).toEqual([
      { id: 'bolt', label: 'Болты и анкеры', count: 1, keep: ['length', 'standard'] },
      { id: 'nut', label: 'Гайки', count: 1 },
      { id: 'washer', label: 'Шайбы', count: 1 },
    ]);
    expect(facets?.type?.map(({ id, count }) => ({ id, count }))).toEqual([{ id: 'болт шестигранный', count: 1 }]);
    const bolts = selectStockCatalog(data, { family: 'bolt', thread: 'M10' }, true);
    expect(bolts.rows).toEqual([bolt, data[2]]);
    expect(bolts.catalogFacets?.type?.map(type => type.id)).toEqual(['болт мебельный', 'болт шестигранный']);
    const nuts = selectStockCatalog(data, { family: 'nut', thread: 'M10' }, true);
    expect(nuts.rows).toEqual([nut]);
    expect(nuts.catalogFacets?.length).toEqual([]);
    expect(nuts.catalogFacets?.standard).toEqual([{ id: 'ГОСТ 5927-70', label: 'ГОСТ 5927-70', count: 1 }]);
  });

  it('старые ключи трубы сохраняют вид, точное сечение, длину и различие обрезков', () => {
    const pipe = { name: 'Труба', metal: 'pipe' as const, assortment: 'Труба 40х20х2' };
    expect(stockCatalogPipe(pipe)).toBe('rect|Труба 40х20х2|0');
    expect(stockCatalogPipe({ ...pipe, name: 'Труба нержавеющая', dims: { length: 6000 } })).toBe('steel|Труба 40х20х2|6000');
    expect(stockCatalogPipe({ ...pipe, assortment: 'Труба Ø30×2', dims: { diameter: 30 } })).toBe('round|Труба Ø30×2|0');
    expect(stockCatalogPipe({ ...pipe, materialKind: 'purchased' })).toBeNull();
    expect(stockCatalogDiameter({ ...pipe, assortment: 'Труба Ø30×2', dims: { diameter: 30 } })).toBeNull();
    expect(stockCatalogDiameter({ name: 'Метиз', dims: { diameter: 30 } })).toBe(30);
  });

  it('сортирует десятичные размеры по значению, а не по частям записи', () => {
    const data = ['1,5', '1,25', '0,75'].map(size => ({ name: `Гайка М10×${size}` }));
    const facets = selectStockCatalog(data, { family: 'nut' }, true).catalogFacets;
    expect(facets?.pitch.map(({ id }) => id)).toEqual(['0.75', '1.25', '1.5']);
  });
});

it('C318 — выдача и признаки по всему отбору, склад, статус и наличие до страниц', async () => {
  const own = new Types.ObjectId(), foreign = new Types.ObjectId();
  const category = { categoryId: own, materialKind: 'fastener' };
  const mats = [
    ...Array.from({ length: 42 }, (_, i) => ({ _id: new Types.ObjectId(), ...category, article: 'A-' + i, name: `Болт М10×${i + 11} DIN 933` })),
    ...Array.from({ length: 3 }, (_, i) => ({ _id: new Types.ObjectId(), ...category, article: 'N-' + i, name: `Гайка М10 DIN ${i + 934}` })),
    { _id: new Types.ObjectId(), ...category, name: 'Гайка без остатка М10' },
    ...Array.from({ length: 13 }, (_, i) => ({ _id: new Types.ObjectId(), ...category, name: 'Круг лепестковый 125×22,2 Р' + (i + 1) })),
    { _id: new Types.ObjectId(), ...category, name: 'Круг полировальный', typeName: 'Насадка' },
    { _id: new Types.ObjectId(), ...category, name: 'Круг TOYEV FBZ, 125 мм' },
    { _id: new Types.ObjectId(), ...category, categoryId: foreign, name: 'Круг чужой лепестковый 230×22,2 Р80' },
    { _id: new Types.ObjectId(), ...category, categoryId: foreign, name: 'Гайка чужая М10' },
  ];
  const find = (name: string, filter: Record<string, unknown>) => ({
    toArray: async () => name === 'categories' ? [{ _id: own, name: 'Метизы' }, { _id: foreign, name: 'Чужая зона' }]
      : name === 'materials' && !filter.offcutOf ? mats : [],
  });
  const stocks = mats.filter(m => !m.name.includes('без остатка')).map(m => ({ materialId: m._id, _id: new Types.ObjectId(), quantity: 1 }));
  const storageFind = jest.fn(() => {
    const chain = { setOptions: () => chain, lean: () => chain, exec: async () => stocks };
    return chain;
  });
  const svc = Object.create(StockSearchService.prototype) as StockSearchService;
  Object.assign(svc, { connection: { db: { collection: (name: string) => ({ find: (filter: Record<string, unknown>) => find(name, filter) }) } },
    storage: { find: storageFind }, core: { readDefaultWarehouse: async () => ({ _id: new Types.ObjectId(), name: 'Учебный склад' }) } });
  const scope = scopeOfZones([{ id: 'own', categoryIds: [String(own)] }]);
  // C340. Счётчик до разбивки на страницы и переход используют один и тот же краткий тип.
  const gallery = { withParts: '0', catalogFacets: '1', catalogGrouping: 'gallery', limit: 1 };
  const landing = await svc.listItems(gallery, scope);
  const circle = landing.catalogFacets?.type.find(t => t.id === 'круг');
  expect(circle).toEqual({ id: 'круг', label: 'Круг', count: 13 });
  expect(landing.catalogFacets).not.toHaveProperty('grit');
  const wheel = { ...gallery, catalogType: circle!.id, catalogWheelKind: 'лепестковый' };
  const wheelPage = await svc.listItems({ ...wheel, page: 2 }, scope);
  expect(wheelPage.total).toBe(13);
  expect(wheelPage.items).toHaveLength(1);
  expect(wheelPage.catalogFacets?.outerDiameter).toEqual([{ id: '125', label: '125', count: 13 }]);
  expect(wheelPage.catalogFacets?.grit?.map(e => e.id)).toEqual(Array.from({ length: 13 }, (_, i) => 'P' + (i + 1)));
  const filtered = await svc.listItems({ ...wheel, catalogGrit: 'P10', catalogBore: '22.2' }, scope);
  expect(filtered).toMatchObject({ total: 1, counts: { all: 1, ok: 1 }, items: [
    { wheelSpecs: { wheelKind: 'Лепестковый', outerDiameter: '125', bore: '22,2', grit: 'P10' } },
  ] });
  expect(filtered.catalogFacets?.grit).toEqual(wheelPage.catalogFacets?.grit);
  expect((await svc.listItems({ ...wheel, catalogGrit: 'P80' }, scope)).total).toBe(0);
  expect((await svc.listItems({ ...wheel, availability: 'none' }, scope)).catalogFacets?.grit).toEqual([]);
  expect((await svc.listItems({ ...wheel, status: 'low' }, scope)).catalogFacets?.grit).toEqual([]);
  expect((await svc.listItems({ catalogGrit: 'P10' }, scope)).total).toBe(1);
  const result = await svc.listItems({ ...gallery, catalogType: circle!.id, limit: 30 }, scope);
  expect(result.total).toBe(circle!.count);
  expect(result.items.map(i => i.id).sort()).toEqual(mats.filter(m => m.name.startsWith('Круг лепестковый')).map(m => String(m._id)).sort());
  expect((await svc.listItems({ catalogType: 'круг' }, scope)).total).toBe(0);
  expect((await svc.listItems({ ...gallery, catalogType: 'насадка' }, scope)).total).toBe(1);
  const q = { search: 'М10', catalogFacets: '1', availability: 'in', status: 'ok', limit: 30 };
  const first = await svc.listItems(q, scope);
  const second = await svc.listItems({ ...q, page: 2 }, scope);
  expect(first).toMatchObject({ total: 45, page: 1, catalogFacets: { family: [{ id: 'bolt', count: 42 }, { id: 'nut', count: 3 }] } });
  expect(second).toMatchObject({ total: 45, page: 2, catalogFacets: first.catalogFacets });
  expect(first.items).toHaveLength(30);
  expect(second.items).toHaveLength(15);
  expect(first.catalogFacets?.length.map(({ id }) => Number(id))).toEqual(Array.from({ length: 42 }, (_, i) => i + 11));
  const nuts = await svc.listItems({ ...q, catalogFamily: 'nut' }, scope);
  expect(nuts.items.map(({ article }) => article)).toEqual(['N-0', 'N-1', 'N-2']);
  expect(nuts.catalogFacets?.length).toEqual([]);
  expect((await svc.listItems({ ...q, search: 'гайки м 10' }, scope)).items.map(({ id }) => id)).toEqual(nuts.items.map(({ id }) => id));
  const restricted = await svc.listItems(q, scopeOfZones([{ id: 'foreign', categoryIds: [String(foreign)] }]));
  expect(restricted).toMatchObject({ total: 1, catalogFacets: { family: [{ id: 'nut', count: 1 }] } });
});
