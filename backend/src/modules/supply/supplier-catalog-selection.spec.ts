import { Types } from 'mongoose';
import { collectSupplierCatalogPage, SUPPLIER_CATALOG_SEARCH_FIELDS } from './supplier-catalog-selection';

describe('Отбор страницы каталога поставщиков', () => {
  it('читает кандидатов один раз и удерживает только ключи страницы', async () => {
    let read = 0;
    async function* rows() {
      for (let n = 0; n < 1800; n++) {
        read++;
        yield {
          _id: new Types.ObjectId(n.toString(16).padStart(24, '0')), k: 'o' as const,
          name: n % 2 ? 'Болт М10×30' : 'Гайка М10 DIN 934', article: String(n), note: 'Поле не передаётся в результат',
        };
      }
    }
    const result = await collectSupplierCatalogPage(rows(), {
      selection: { family: 'nut' }, includeCounts: true, search: 'М10',
      categoryHits: new Set(), skip: 30, limit: 3,
    });
    expect(read).toBe(1800);
    expect(result.total).toBe(900);
    expect(result.catalogFacets?.family).toEqual([
      { id: 'bolt', label: 'Болты и анкеры', count: 900 }, { id: 'nut', label: 'Гайки', count: 900 },
    ]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toEqual({ _id: new Types.ObjectId('00000000000000000000003c'), k: 'o' });
    for (const field of ['priceHistory', 'photos', 'stockQty']) {
      expect(SUPPLIER_CATALOG_SEARCH_FIELDS).not.toHaveProperty(field);
    }
  });

  it('применяет выбранный признак до лимита выгрузки и завершает курсор по лимиту', async () => {
    let read = 0, closed = false;
    async function* rows() {
      try {
        for (const [i, name] of ['Болт М10×30', 'Гайка М10', 'Гайка М10 DIN 934'].entries()) {
          read++;
          yield { _id: new Types.ObjectId(i.toString(16).padStart(24, '0')), k: 'o' as const, name };
        }
      } finally { closed = true; }
    }
    const result = await collectSupplierCatalogPage(rows(), {
      selection: { family: 'nut' }, includeCounts: false, search: 'М10',
      categoryHits: new Set(), skip: 0, limit: 1, stopAtLimit: true,
    });
    expect(result.rows).toEqual([{ _id: new Types.ObjectId('000000000000000000000001'), k: 'o' }]);
    expect(read).toBe(2);
    expect(closed).toBe(true);
  });
});
