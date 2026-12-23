import { movementDateRange } from './movement-date-range';

describe('C366 · журнал движений по Москве', () => {
  it('включает обе границы календарного года, исключает полночь после последней даты', () => {
    const range = movementDateRange('2026-12-31', '2027-01-01')!;
    expect(range).toEqual({ $gte: new Date('2026-12-30T21:00:00Z'), $lt: new Date('2027-01-01T21:00:00Z') });
  });

  it('поддерживает односторонние фильтры, високосную дату и отсутствие фильтра', () => {
    expect(movementDateRange('2024-02-29')).toEqual({ $gte: new Date('2024-02-28T21:00:00Z') });
    expect(movementDateRange(undefined, '2024-02-29')).toEqual({ $lt: new Date('2024-02-29T21:00:00Z') });
    expect(movementDateRange()).toBeUndefined();
    expect(() => movementDateRange('31.12.2026')).toThrow('ГГГГ-ММ-ДД');
  });

  it('учитывает историческое изменение московского смещения', () => {
    expect(movementDateRange('2014-10-26', '2014-10-26')).toEqual({
      $gte: new Date('2014-10-25T20:00:00Z'), $lt: new Date('2014-10-26T21:00:00Z'),
    });
  });
});
