import PDFKit from 'pdfkit';
import { PDFDocument } from 'pdf-lib';
import { projectPdf, type ProjectExport } from './project-export';
import { defaultProjectTemplate } from './project-template';

describe('Печатные различия для одинакового заказа', () => {
  it('таблица отделяет короткое описание и центрирует номер по высоте строки', async () => {
    const text = jest.spyOn(PDFKit.prototype, 'text');
    const rect = jest.spyOn(PDFKit.prototype, 'rect');
    try {
      await projectPdf({ title: 'Парк', customer: 'Заказчик', revision: 1, issues: [],
        companies: [{ pdfEdition: 2, name: 'Фирма', markupPct: 0, template: { ...defaultProjectTemplate(), layout: 'classic' } }],
        lines: [{ sourceNo: '37', article: 'А-15', name: 'Скамья', unit: 'шт', quantity: 3, description: 'Сталь',
          priceUrl: '', priceSource: '', basePrice: 100, review: '', issues: [], markupPct: 0 }],
      }, true);
      const call = (value: string) => text.mock.calls.find(([s]) => s === value)!;
      expect(call('Описание')).toBeDefined();
      expect(Number(call('Сталь')[1])).toBeGreaterThan(Number(call('Арт. А-15')[1]));
      const [, y, , h] = rect.mock.calls[1];
      expect(Math.abs(Number(call('37')[2]) + 6 - Number(y) - Number(h) / 2)).toBeLessThan(1);
    } finally { text.mockRestore(); rect.mockRestore(); }
  });
  it.each([['classic', 3], ['compact', 3], ['photo', 3], ['compact', 2]] as const)(
    '%s · редакция %s · сохраняет факты, порядок и сумму', async (layout, pdfEdition) => {
    const input: ProjectExport = {
      title: 'Парк', customer: 'Заказчик', revision: 1, issues: ['Скрыто'],
      companies: [{ pdfEdition, name: 'Фирма', number: 'КП-0184/А-2', markupPct: 10, template: {
        ...defaultProjectTemplate(), layout, payment: 'Аванс 20 %', delivery: 'Со склада',
        details: 'Реквизиты '.repeat(95) + 'КОНЕЦ',
      } }],
      lines: [100, 10, null].map((basePrice, index) => ({
        sourceNo: String(index + 1), article: 'А-15', name: 'Скамья', unit: 'шт', quantity: 3,
        description: index ? 'Описание' : 'Покрытие '.repeat(150) + 'ЛАК',
        priceUrl: 'https://example.org', priceSource: 'Скрыто', basePrice, estimated: !index,
        review: 'Скрыто', issues: [], markupPct: 0,
      })),
    };
    const text = jest.spyOn(PDFKit.prototype, 'text');
    try {
      const pdf = await PDFDocument.load(await projectPdf(input, true, {
        first: { textTop: 0.21, textBottom: 0.7 }, next: { textTop: 0.1, textBottom: 0.6 },
      }));
      expect(pdf.getPageCount()).toBeGreaterThan(1);
      const values = text.mock.calls.map(([s]) => String(s).replace(/\s+/gu, ' '));
      const printed = values.join(' ');
      expect(printed).toContain(layout === 'compact' ? 'Исх. № КП-0184/А-2' : '№ КП-0184/А-2');
      expect(printed).not.toMatch(/Скрыто|example.org/);
      for (const word of ['Ориентировочно', 'Цена уточняется', 'ЛАК', 'КОНЕЦ', 'Аванс 20 %', 'Со склада']) {
        expect(printed).toContain(word);
      }
      expect(printed.match(/363,00 руб\./gu)).toHaveLength(1);
      expect(printed.match(/330,00 руб\./gu)).toHaveLength(1);
      expect(printed.match(/110,00 руб\./gu)).toHaveLength(1);
      const total = values.indexOf('Итого по указанным ценам');
      const name = values.findIndex(v => v.endsWith('Скамья'));
      expect(name).toBeGreaterThan(0);
      expect(values.includes('Кол-во')).toBe(layout === 'classic');
      expect(printed.includes('по проекту')).toBe(pdfEdition === 2);
      expect(printed.includes('для объекта')).toBe(layout === 'compact' && pdfEdition === 3);
      expect(printed.includes('Предлагаем поставить')).toBe(layout === 'compact');
      expect(values.includes('1. Скамья')).toBe(layout === 'photo');
      expect(printed).not.toContain('СМЕТА ПО ПОЗИЦИЯМ');
      expect(total).toBeGreaterThanOrEqual(0);
      expect(total < name).toBe(layout === 'compact');
      expect(values.indexOf('Код А-15') >= 0).toBe(layout === 'compact');
      expect(values.includes('Цена 110,00 руб.')).toBe(layout === 'photo');
    } finally { text.mockRestore(); }
  });
});
