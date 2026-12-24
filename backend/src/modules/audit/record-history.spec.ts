import { diffSnapshots, simple, withChanges } from './record-history';

describe('record-history (И.1): «было → стало» из соседних снимков', () => {
  it('меняется поле — было и стало; служебные поля и списки не показываем', () => {
    const ch = diffSnapshots({ title: 'Болт М8', qty: 10, updatedAt: '1', photos: [1] }, { title: 'Болт М8', qty: 12, updatedAt: '2', photos: [1, 2] });
    expect(ch).toEqual([{ field: 'qty', from: 10, to: 12 }]);
  });

  it('стёртое значение — «стало» null; объект показывается названием', () => {
    expect(diffSnapshots({ notes: 'срочно', supplier: { name: 'Металлбаза' } }, { notes: '', supplier: { name: 'Крепёж' } }))
      .toEqual([{ field: 'notes', from: 'срочно', to: null }, { field: 'supplier', from: 'Металлбаза', to: 'Крепёж' }]);
  });

  it('деньги скрыты от ролей без денег', () => {
    expect(diffSnapshots({ priceHint: 100, qty: 1 }, { priceHint: 200, qty: 2 }, false)).toEqual([{ field: 'qty', from: 1, to: 2 }]);
  });

  it('история заявки применяет ту же денежную маску, что и карточка', () => {
    const before = { invoiceAmount: 75, invoiceNote: 'Условия оплаты', lineAmount: 25, notes: 'Уточняем', total: 125 };
    const after = { invoiceAmount: 90, invoiceNote: 'Условия договора', lineAmount: 30, notes: 'Доставка утром', total: 130 };
    const events = [{ details: { after } }, { details: { after: before } }];
    expect(withChanges(events, false)[0].changes).toEqual([{ field: 'notes', from: 'Уточняем', to: 'Доставка утром' }]);
    expect(withChanges(events, true)[0].changes).toHaveLength(Object.keys(after).length);
  });

  it('первый снимок — только заполненные поля без «было»', () => {
    expect(diffSnapshots(null, { title: 'Гайка', qty: 0, paid: false, notes: null })).toEqual([{ field: 'title', from: null, to: 'Гайка' }, { field: 'qty', from: null, to: 0 }]);
  });

  it('withChanges: журнал «сначала новые» — сравнение по времени, порядок сохраняется', () => {
    const items = [
      { action: 'x.updated', details: { after: { status: 'ordered', qty: 5 } } },
      { action: 'x.updated', details: { after: { status: 'requested', qty: 5 } } },
      { action: 'x.created', details: { after: { status: 'requested', qty: 4 } } },
    ];
    const r = withChanges(items, true);
    expect(r[0].changes).toEqual([{ field: 'status', from: 'requested', to: 'ordered' }]);
    expect(r[1].changes).toEqual([{ field: 'qty', from: 4, to: 5 }]);
    expect(r[2].first).toBe(true);
  });

  it('simple: дата строкой, список — не сравнивается', () => {
    expect(simple(new Date('2026-10-21T00:00:00Z'))).toBe('2026-10-21T00:00:00.000Z');
    expect(simple([1])).toBeUndefined();
  });
  it('частичная запись (чистка артикулов): только изменённые поля, остальное не «стирается»', () => {
    const r = withChanges([
      { action: 'stock.item.article.cleaned', details: { partial: true, after: { article: '90664165' } } },
      { action: 'stock.item.updated', details: { after: { name: 'Микрометр', article: 'СКЛ-2026-001', unit: 'шт' } } },
    ], true);
    expect(r[0].changes).toEqual([{ field: 'article', from: 'СКЛ-2026-001', to: '90664165' }]);
  });
  it('частичная запись без прошлых снимков — «было» из самой записи (before)', () => {
    const r = withChanges([{ action: 'stock.item.article.cleaned', details: { partial: true, before: { article: 'СКЛ-2026-001' }, after: { article: '90664165', internalArticle: 'СКЛ-2026-001' } } }], true);
    expect(r[0].changes).toEqual([{ field: 'article', from: 'СКЛ-2026-001', to: '90664165' }, { field: 'internalArticle', from: null, to: 'СКЛ-2026-001' }]);
  });

  it('возврат поля показывает точное предыдущее значение после неаудированной правки и без прошлых снимков', () => {
    const exact = { action: 'supply.request.updated', details: { partial: true, before: { deliveryNote: null },
      after: { deliveryNote: 'Утром' }, meta: { via: 'supply.request.restore-text' } } };
    const old = { action: 'supply.request.updated', details: { after: { deliveryNote: 'Вечером', qty: 3 } } };
    for (const events of [[exact, old], [exact]]) {
      expect(withChanges(events, false)[0]).toMatchObject({ first: false, changes: [{ field: 'deliveryNote', from: null, to: 'Утром' }] });
    }
  });

  it.each(['supply.invoiced_line', 'supply.price_after_receipt'])('правка снабжения %s берёт точное «было» и дополняет полный снимок', (rule) => {
    const old = { action: 'supply.request.updated', details: { after: { title: 'Лист', notes: 'Сверить', qty: 3, priceHint: 90 } } };
    const edit = { action: 'admin.override', details: {
      before: { qty: 4, priceHint: 120 }, after: { qty: 5, priceHint: 150 }, meta: { rule },
    } };
    const fresh = { action: 'supply.request.updated', details: { after: { title: 'Лист', notes: 'Всё сверено', qty: 5, priceHint: 150 } } };
    const events = [fresh, edit, old];
    expect(withChanges(events, true)[1].changes).toEqual([
      { field: 'qty', from: 4, to: 5 },
      { field: 'priceHint', from: 120, to: 150 },
    ]);
    expect(withChanges(events, false)[1].changes).toEqual([{ field: 'qty', from: 4, to: 5 }]);
    expect(withChanges(events, true)[0].changes).toEqual([{ field: 'notes', from: 'Сверить', to: 'Всё сверено' }]);
    expect(withChanges([edit], true)[0].first).toBe(false);
  });

  it('C366 · 88 · корзина заявки не стирает текст, реальные правки до и после сохраняются', () => {
    const initial = { notes: 'До полудня', deliveryNote: 'Связаться с водителем', qty: 10 };
    const edited = { ...initial, notes: 'После полудня' };
    const restored = { ...edited, qty: 6, receivedQty: 4 };
    const items = [
      { action: 'supply.request.updated', details: { after: { ...restored, notes: '' } } },
      { action: 'supply.request.restored', details: { after: restored } },
      { action: 'supply.request.deleted', details: { after: { id: '88', deleted: true } } },
      { action: 'supply.request.received', details: { partial: true, after: { qty: 6, receivedQty: 4 } } },
      { action: 'supply.request.updated', details: { after: edited } },
      { action: 'supply.request.created', details: { after: initial } },
    ];
    const history = withChanges(items, false);
    expect(history[0].changes).toEqual([{ field: 'notes', from: 'После полудня', to: null }]);
    expect(history[1].changes).toEqual([]);
    expect(history[2].changes).toEqual([]);
    expect(history[3].changes).toContainEqual({ field: 'receivedQty', from: null, to: 4 });
    expect(history[4].changes).toEqual([{ field: 'notes', from: 'До полудня', to: 'После полудня' }]);
    // Журнал мог быть обрезан на событии удаления.
    const short = withChanges(items.slice(0, 3), true);
    expect(short[1].changes).toEqual([]);
    expect(short[0].changes).toEqual(history[0].changes);
  });
});
