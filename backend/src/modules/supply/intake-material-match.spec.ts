import { matchIntakeMaterial } from './intake-material-match';

const line = { title: 'Профиль 20х40 АД31 RAL 9010 левый', article: '001-А', unit: 'шт.' };
const card = { id: 'A1', name: line.title, article: line.article, unit: 'шт' };
const review = { kind: 'review', reason: expect.stringMatching(/\S/) };

describe('matchIntakeMaterial', () => {
  it('сверяет полное название, регистр, пробелы и шт. без изменения входа', () => {
    const item = Object.freeze({ ...line, title: ' Профиль\u00a0 20х40 ад31 RAL 9010 ЛЕВЫЙ ', article: ' 001-а ', unit: ' ШТ. ' });
    expect(matchIntakeMaterial(item, [Object.freeze(card)])).toEqual({ kind: 'link', id: 'A1' });
  });

  it('принимает название из счёта и не считает одну карточку дважды', () => {
    for (const name of ['Профиль', line.title]) {
      expect(matchIntakeMaterial(line, [{ ...card, name, invoiceName: line.title.toUpperCase() }]))
        .toEqual({ kind: 'link', id: card.id });
    }
  });

  it('разрешает создание только без пересечений по артикулу и названиям', () => {
    expect(matchIntakeMaterial(line, [])).toEqual({ kind: 'create' });
    expect(matchIntakeMaterial(line, [{ ...card, article: '002', name: 'Профиль' }])).toEqual({ kind: 'create' });
  });

  it.each(['article', 'title', 'unit'])('не создаёт при пустом поле %s', field => {
    expect(matchIntakeMaterial({ ...line, [field]: ' \t' }, [])).toEqual(review);
  });

  it.each([['9010', '9011'], ['20х40', '20х400'], ['АД31', 'АД33'], ['левый', 'правый'], ['20х40', '20×40']])(
    'не объединяет %s и %s', (from, to) => {
      expect(matchIntakeMaterial({ ...line, title: line.title.replace(from, to) }, [card])).toEqual(review);
    },
  );

  it.each([
    { article: '1-А' }, { article: undefined }, { article: '001А' }, { deleted: true },
    { id: ' ' }, { name: '', invoiceName: line.title }, { unit: '' }, { unit: 'уп.' },
    { name: 'Профиль', invoiceName: line.title, article: '002' },
  ])('останавливается при конфликте или неполной карточке %j', change => {
    expect(matchIntakeMaterial(line, [{ ...card, ...change }])).toEqual(review);
  });

  it.each([{ deleted: true }, { article: '002' }, { name: 'Другой' }, { unit: 'м' }, {}])(
    'второй кандидат %j блокирует даже точное совпадение в любом порядке', change => {
      const other = { ...card, id: 'B', ...change };
      expect(matchIntakeMaterial(line, [card, other])).toEqual(review);
      expect(matchIntakeMaterial(line, [other, card])).toEqual(review);
    },
  );

  it.each(['Услуги по резке', 'Транспортная услуга', 'Доставка', 'АВАНС 50%', 'Платёж (авансовый)', 'Предоплата'])(
    'не создаёт и не привязывает: %s', title => {
      expect(matchIntakeMaterial({ ...line, title }, [])).toEqual(review);
      expect(matchIntakeMaterial({ ...line, title }, [{ ...card, name: title }])).toEqual(review);
    },
  );

  it('сверяет код карточки отдельно от артикула и требует подтверждённый цвет', () => {
    const variant = { ...card, sku: 'Q-7', internalArticle: 'СКЛ-2026-1', colors: ['Красный', 'Белый'] };
    const plan = { ...line, internalArticle: 'Q-7', color: 'белый' };
    expect(matchIntakeMaterial(plan, [variant])).toEqual({ kind: 'link', id: card.id });
    expect(matchIntakeMaterial({ ...plan, internalArticle: 'СКЛ-2026-1' }, [variant])).toEqual({ kind: 'link', id: card.id });
    for (const change of [{ color: undefined }, { color: 'RAL 9010' }, { internalArticle: 'Q-8' }, { article: 'Q-7' }]) {
      expect(matchIntakeMaterial({ ...plan, ...change }, [variant])).toEqual(review);
    }
    expect(matchIntakeMaterial({ ...line, article: 'Q-7', title: 'Иная позиция' }, [variant])).toEqual(review);
  });

  it('проверяет единицу услуги и не пересчитывает массу', () => {
    expect(matchIntakeMaterial({ ...line, unit: 'усл.' }, [])).toEqual(review);
    expect(matchIntakeMaterial({ ...line, unit: 'кг' }, [{ ...card, unit: 'т' }])).toEqual(review);
  });
});
