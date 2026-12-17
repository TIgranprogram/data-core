import { BadRequestException } from '@nestjs/common';
import { invoiceSearch } from './invoice-search';

describe('C342 · поиск в счёте', () => {
  const matches = (q: string, title: string, article = '') => invoiceSearch(q)!.line.$and.every(
    term => term.$or.some(field => field.title?.test(title) || field.article?.test(article)),
  );

  it.each(['сиденья', 'сидения', 'сиденье', 'сидени', 'сидений', 'сидениями', 'сиденьями', 'сиден', 'сиденье арена', 'АРЕНА  сидения'])(
    'находит «Сидение АРЕНА» по «%s»', q => {
      expect(matches(q, 'Сидение АРЕНА')).toBe(true);
      expect(matches(q, 'Сиденье АРЕНА')).toBe(true);
    },
  );

  it('требует все содержательные слова и сохраняет знаки артикула и номера', () => {
    expect(matches('сидения для трибуны', 'Сидение АРЕНА')).toBe(false);
    expect(matches('сидения для трибуны', 'Сиденье, трибуна АРЕНА')).toBe(true);
    expect(matches('ЕЖ+7(2) сидение', 'Сиденье', 'ЁЖ+7(2)')).toBe(true);
    expect(matches('ЕЖ+7(2)', '', 'ЕЖ72')).toBe(false);
    expect(matches('.*', 'АРЕНА')).toBe(false);
    const number = invoiceSearch('А.1+(2)/03')!.header[0].no!;
    expect(number.test('А.1+(2)/03')).toBe(true);
    expect(number.test('АБ12/03')).toBe(false);
  });

  it('пустой запрос не требует поиска, чрезмерный и некорректный отклоняются', () => {
    expect(invoiceSearch()).toBeNull();
    expect(invoiceSearch('   ')).toBeNull();
    for (const q of ['а'.repeat(257), 'А\0Б', '1 2 3 4 5 6 7 8 9 10 11 12 13', ['а', 'б']]) {
      expect(() => invoiceSearch(q as string)).toThrow(BadRequestException);
    }
  });
});
