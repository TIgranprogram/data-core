import { planDrafts, type DraftProduct } from './project-draft-match';
import type { SavedLine } from './project-match';

const line: SavedLine = {
  sourceNo: '9', sourceKey: 'item-1', name: 'Стойка баскетбольная', description: 'Сталь, 200×300 мм',
  productId: null, confirmedSku: '', confirmedName: '', article: '', image: { id: 'photo', size: 2, sha: 'abc' },
  unit: 'шт.', quantity: 3, basePrice: 880, markupPct: 10, priceSource: '', priceUrl: '', review: 'АНАЛОГ · проверить цену',
};
const card = { _id: 'p', sku: '001', name: line.name, unit: 'шт', description: line.description };
const plan = (...products: DraftProduct[]) => planDrafts([line], products)[0];

describe('Сверка проекта с продукцией', () => {
  it('сохраняет выбор между привязкой и новым черновиком, независимо от цены', () => {
    expect(plan()).toMatchObject({ action: 'create', identity: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(planDrafts([{ ...line, quantity: 4, basePrice: 90 }], [])[0].identity).toBe(plan().identity);
    expect(plan(card)).toMatchObject({ action: 'link', productId: 'p' });
    expect(planDrafts([{ ...line, productId: 'p' }], [card])[0].action).toBe('bound');
  });
  it.each([{ deletedAt: new Date() }, { status: 'archived' }, { unit: 'пара' }, { sku: '' },
    { description: 'Сталь, 200×301 мм' }, { name: 'Баскетбольная стойка с кольцом' },
    { draftIdentity: plan().identity, name: 'Другое', description: '' },
  ])('останавливается при неоднозначности %j', difference => {
    expect(plan({ ...card, ...difference }).action).toBe('review');
  });
  it('не выбирает первый дубль и не сопоставляет по одному артикулу', () => {
    expect(plan(card, { ...card, _id: 'q', sku: '002' }).action).toBe('review');
    expect(planDrafts([{ ...line, article: '999' }], [card])[0].action).toBe('review');
    expect(planDrafts([{ ...line, article: '999' }], [])[0].action).toBe('review');
    expect(planDrafts([{ ...line, description: 'Модель\nАрт.УТ 067' }], [{ _id: 'y', name: 'Груша', sku: 'УТ-067' }])[0].action).toBe('review');
  });
  it('сверяет обозначение модели в обе стороны между проектами', () => {
    const a = { ...line, name: 'Площадка', description: 'Арт. AB123' };
    const b = { ...line, name: 'Модуль AB123', description: 'Нержавеющая сталь' };
    for (const [first, second] of [[a, b], [b, a]]) {
      expect(planDrafts([first], [{ ...second, _id: 'p', sku: 'КП-1' }])[0].action).toBe('review');
    }
  });
  it('различает два номера 9 и исключает похожие строки в одном проекте', () => {
    const other = { ...line, sourceKey: 'item-2' };
    expect(planDrafts([line, other], []).map(x => x.action)).toEqual(['review', 'review']);
    expect(planDrafts([line, { ...other, name: 'Канат', description: 'Шпагат' }], []).map(x => x.action)).toEqual(['create', 'create']);
  });
  it.each([{ image: null }, { review: 'Кандидат в реестре' }, { description: '' }, { description: 'Подсветка LED 4000 К' }])(
    'откладывает строки с пропусками %j', patch => expect(planDrafts([{ ...line, ...patch }], [])[0].action).toBe('review'));
});
