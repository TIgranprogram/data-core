import { createStockCatalogCollector, selectStockCatalog, stockCatalogRequest, stockWheelSpecs } from './catalog-selection';
import { WHEEL_AXES, wheelSpecs } from './catalog-wheel';

describe('C346 · маркировка абразивных кругов', () => {
  it.each(['125×1,20×22,20', '125 x 22.2 x 1.2 мм', 'Ø125*1.2*22,2мм'])('отличает толщину от посадки в %s', size => {
    expect(wheelSpecs('Диск отрезной ' + size)).toEqual({ wheelKind: 'Отрезной', outerDiameter: '125', wheelThickness: '1,2', bore: '22,2' });
  });

  it('не превращает количество лепестков или артикул в зернистость, посадку в толщину', () => {
    expect(stockWheelSpecs({ name: 'Круг лепестковый 125х22.2 (80 лепестков)', article: 'Р40' }))
      .toEqual({ wheelKind: 'Лепестковый', outerDiameter: '125', bore: '22,2' });
    expect(wheelSpecs('Круг лепестковый (80 лепестков) Р40_2')).toEqual({ wheelKind: 'Лепестковый', grit: 'P40' });
    expect(wheelSpecs('Круг шлифовальный 125 мм Р80')).toEqual({ wheelKind: 'Шлифовальный', outerDiameter: '125', grit: 'P80' });
    expect(stockWheelSpecs({ name: 'Круг отрезной, арт. 125x22x1 Р40', article: '125x22x1' })).toEqual({ wheelKind: 'Отрезной' });
    expect(wheelSpecs('Круг лепестковый 125х22 Артикул: P80')).toEqual({ wheelKind: 'Лепестковый', outerDiameter: '125', bore: '22' });
    expect(wheelSpecs('Диск отрезной эскиз ХР40-125x22x1')).toEqual({ wheelKind: 'Отрезной' });
    expect(wheelSpecs('Фибровый круг 125х22мм, P60')).toEqual({ wheelKind: 'Фибровый', outerDiameter: '125', bore: '22', grit: 'P60' });
  });

  it('не делает выводов для неизвестных и противоречивых данных', () => {
    expect(wheelSpecs('Диск пильный 210х30х2')).toBeUndefined();
    expect(wheelSpecs('Круг стальной 125х22')).toBeUndefined();
    expect(wheelSpecs('Диск зачистной 125x22x32')).toEqual({ wheelKind: 'Зачистной', outerDiameter: '125' });
    expect(wheelSpecs('Круг лепестковый 125х22 115х22 P40 P80')).toEqual({ wheelKind: 'Лепестковый' });
    expect(wheelSpecs('Круг отрезной 125х22,2')).toEqual({ wheelKind: 'Отрезной', outerDiameter: '125' });
    expect(stockWheelSpecs({ name: 'Круг отрезной 125х1х22', metal: 'sheet' })).toBeUndefined();
    expect(stockWheelSpecs({ name: 'Круг отрезной 125х1х22', article: 'Круг отрезной 125х1х22' })).toBeUndefined();
  });

  it('снабжение сохраняет прежний запрос и ответ, все пять осей подключает склад', () => {
    const query = { catalogFacets: '1', catalogType: 'круг', catalogWheelKind: 'отрезной', catalogOuterDiameter: '125',
      catalogWheelThickness: '1.2', catalogBore: '22.2', catalogGrit: 'P80' };
    const supplier = stockCatalogRequest(query);
    expect(supplier.selection).toEqual({ type: 'круг' });
    const collector = createStockCatalogCollector(supplier.selection, true);
    expect(collector.accept({ name: 'Круг лепестковый Р40', typeName: 'Круг' })).toBe(true);
    for (const axis of WHEEL_AXES) expect(collector.catalogFacets()).not.toHaveProperty(axis);
    const { selection } = stockCatalogRequest(query, true);
    expect(selection).toEqual({ type: 'круг', wheelKind: 'отрезной', outerDiameter: '125', wheelThickness: '1.2', bore: '22.2', grit: 'P80' });
    const row = { name: 'Круг отрезной 125×1,2×22,2 P80', typeName: 'Круг' };
    expect(selectStockCatalog([row, { ...row, name: 'Круг шлифовальный Р80' }], selection, false)).toEqual({ rows: [row] });
  });
});
