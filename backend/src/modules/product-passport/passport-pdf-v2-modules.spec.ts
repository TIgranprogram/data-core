import PDFDocument from 'pdfkit';
import { join } from 'path';
import sharp from 'sharp';
import { fontDir } from './passport-pdf';
import { A5 } from './passport-pdf-v2-common';
import { layoutV2 } from './passport-pdf-v2-layout';
import type { PdfV2Input } from './passport-pdf-v2';
import { parseModules, type PassportModule } from '../../common/passport/modules';
import { normalizePassportDefaults } from '../showcase/passport-defaults';

/** C095: паспорт сборного изделия — раздел «Состав изделия: модули» и проверка ввода модулей. */
const doc = () => {
  const d = new PDFDocument({ autoFirstPage: false });
  d.registerFont('gost', join(fontDir(), 'gost-a.ttf'));
  d.registerFont('gost-i', join(fontDir(), 'gost-a-slanted.ttf'));
  return d;
};
const PIC = 'a'.repeat(24);
const printed = async (modules?: unknown[]) => {
  const buf = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#fff' } }).png().toBuffer();
  const input = {
    passport: { name: 'Экотропа', passportNumber: '1', status: 'draft', length: 120000, width: 1200, height: 90, modules },
    org: { name: 'Проверка' }, text: { sections: [], sizeLayout: 2, layout: 2 }, images: {}, moduleImages: { [PIC]: buf }, withStamp: false, mode: 'pages',
  } as unknown as PdfV2Input;
  const d = doc();
  const spy = jest.spyOn(d, 'text');
  const img = jest.spyOn(d, 'image');
  for (const p of layoutV2(d, input, '#000')) { d.addPage({ size: [A5.w, A5.h], margin: 0 }); for (const dr of p.draws) dr.draw(d, dr.y); }
  d.end();
  return { lines: spy.mock.calls.map(([s]) => String(s)), images: img.mock.calls.length };
};

describe('C095: раздел «Состав изделия: модули»', () => {
  it('1 модуль — название, габариты, количество, рисунок; без «Итого»', async () => {
    const { lines, images } = await printed([{ name: 'Прямой модуль 2 м', dims: '2000×1200×90 мм', qty: 50, photoId: PIC }]);
    expect(lines.some((s) => s.endsWith('Состав изделия: модули'))).toBe(true);
    expect(lines).toContain('1. Прямой модуль 2 м');
    expect(lines).toContain('Габариты: 2000×1200×90 мм · Количество: 50 шт.'); // 14.11: подпись под рисунком одной строкой, по центру
    expect(images).toBe(1);
    expect(lines.some((s) => s.includes('Итого модулей'))).toBe(false);
  });
  it('3 модуля — «Итого модулей: 27 шт.»; модуль без рисунка печатается без рамки', async () => {
    const { lines, images } = await printed([{ name: 'Прямой', qty: 20, photoId: PIC }, { name: 'Поворотный', qty: 5 }, { name: 'Торцевой', qty: 2 }]);
    expect(lines).toContain('2. Поворотный');
    expect(lines).toContain('Количество: 5 шт.');
    expect(lines).toContain('Итого модулей: 27 шт.');
    expect(images).toBe(1);
  });
  it('паспорт без модулей — раздела нет', async () => {
    expect((await printed()).lines.some((s) => s.includes('модули'))).toBe(false);
    expect((await printed([])).lines.some((s) => s.includes('модули'))).toBe(false);
  });
});

describe('ПС-1.1: ручные модули упрощённого паспорта', () => {
  const modules: PassportModule[] = [
    { name: 'Тропа', dims: '12 м', qty: 2, photoId: PIC },
    { name: 'Тропа', qty: 3, photoId: 'b'.repeat(24) },
    { name: 'Поворот перехода ' + 'граница соединения '.repeat(5), qty: 7, photoId: 'c'.repeat(24) },
    { name: 'Торец лестницы', dims: '3000 × 1000 × 90 мм с опорами', qty: 4, photoId: 'd'.repeat(24) },
    { name: 'Стойка без рисунка', qty: 1 },
  ];
  type Mark = { page: number; label: string };
  const recordLayout = (rows: typeof modules, moduleImages: PdfV2Input['moduleImages'], enabled: boolean) => {
    const input: PdfV2Input = {
      passport: {
        name: 'Учебная тропа', passportNumber: '1', status: 'issued', variant: 'short',
        presentationVersion: 1, ...(enabled ? { shortModules: true } : {}),
        length: 120000, width: 1200, height: 90, modules: rows, compositionPresentation: 'tree',
        compositionSheet: [{ word: 'Деталь', label: 'Дерево изделия', qty: 1 }],
      },
      org: { name: 'Проверка' },
      text: { sections: [], description: 'Переход между площадками.', purpose: 'Проход пешеходов.', sizeLayout: 2, layout: 2 },
      images: {}, moduleImages, withStamp: false, mode: 'pages',
    };
    const d = doc();
    const marks: Mark[] = [];
    let page = 0;
    d.on('pageAdded', () => { page += 1; });
    const text = d.text.bind(d);
    jest.spyOn(d, 'text').mockImplementation((...args: Parameters<typeof d.text>) => {
      marks.push({ page, label: String(args[0]) });
      return text(...args);
    });
    const image = d.image.bind(d);
    jest.spyOn(d, 'image').mockImplementation((...args: Parameters<typeof d.image>) => {
      marks.push({ page, label: Object.keys(moduleImages ?? {}).find((id) => moduleImages?.[id] === args[0]) ?? 'другой рисунок' });
      return image(...args);
    });
    try {
      const pages = layoutV2(d, input, '#000');
      for (const p of pages) {
        d.addPage({ size: [A5.w, A5.h], margin: 0 });
        for (const dr of p.draws) dr.draw(d, dr.y);
      }
      return { pages: pages.length, marks };
    } finally { d.end(); }
  };

  it('держит заголовок, рисунки, обе подписи и итог на своих страницах', async () => {
    const sizes = [[520, 80], [110, 340], [490, 180], [150, 450]];
    const photoIds = modules.flatMap((m) => m.photoId ? [m.photoId] : []);
    const pairs = await Promise.all(sizes.map(async ([width, height], i) => [
      photoIds[i],
      await sharp({ create: { width, height, channels: 3, background: ['#9234ea', '#983100', '#224482', '#144211'][i] } }).png().toBuffer(),
    ] as const));
    const { marks } = recordLayout(modules, Object.fromEntries(pairs), true);
    const mark = (label: string) => {
      const found = marks.filter((m) => m.label === label);
      expect(found).toHaveLength(1);
      return found[0];
    };
    const section = mark('1.4 Состав изделия: модули');
    let previous = marks.indexOf(section);
    modules.forEach((m, i) => {
      const title = mark(`${i + 1}. ${m.name.trim()}`);
      const caption = mark(`${m.dims ? `Габариты: ${m.dims} · ` : ''}Количество: ${m.qty} шт.`);
      expect(title.page).toBe(caption.page);
      expect(marks.indexOf(title)).toBeGreaterThan(previous);
      if (m.photoId) {
        const picture = mark(m.photoId);
        expect(picture.page).toBe(title.page);
        expect(marks.indexOf(picture)).toBeGreaterThan(previous);
        expect(marks.indexOf(picture)).toBeLessThan(marks.indexOf(title));
      }
      previous = marks.indexOf(caption);
    });
    expect(section.page).toBe(mark('1. Тропа').page);
    expect(mark('4. Торец лестницы').page).toBeGreaterThan(section.page);
    const total = mark('Итого модулей: 17 шт.');
    expect(total.page).toBe(mark('5. Стойка без рисунка').page);
    expect(marks.indexOf(total)).toBeGreaterThan(previous);
    expect(marks.some(({ label }) => label.includes('Дерево изделия'))).toBe(false);
  });

  it('печатает пустой новый short как старый со скрытым списком', () => {
    const oldShort = recordLayout(modules, {}, false);
    expect(oldShort.marks.some(({ label }) => label.includes('Состав изделия: модули'))).toBe(false);
    expect(recordLayout([], {}, true)).toEqual(oldShort);
  });

  it('переносит длинную подпись без рисунка по ширине, сохраняя блок на одной странице', () => {
    const name = Array.from({ length: 60 }, () => 'А').join('\n');
    const dims = 'Габарит\t1000\n× 500 мм';
    const { marks } = recordLayout([{ name, dims, qty: 6 }], {}, true);
    const title = marks.find(({ label }) => label === `1. ${name.replaceAll('\n', ' ')}`);
    const caption = marks.find(({ label }) => label === 'Габариты: Габарит 1000 × 500 мм · Количество: 6 шт.');
    expect(title?.page).toBeGreaterThan(0);
    expect(caption?.page).toBe(title?.page);
  });

  it.each([undefined, Buffer.from('битый файл')])('останавливается на заданном нечитаемом рисунке %s', (pic) => {
    const rows = [{ name: 'Первый', qty: 3 }, { ...modules[0], name: 'Сломанный' }];
    expect(() => recordLayout(rows, pic ? { [PIC]: pic } : {}, true))
      .toThrow('Модуль 2 «Сломанный»: рисунок недоступен или не читается');
  });
});

describe('C142: состав на листе черновика', () => {
  const sheetOf = async (compositionSheet: unknown, status = 'draft', modules: unknown[] = []) => {
    const input = {
      passport: { name: 'Горка', passportNumber: '1', status, modules, length: 1000, width: 500, height: 200, compositionSheet },
      org: { name: 'Проверка' }, text: { sections: [], sizeLayout: 2, layout: 2 }, images: {}, withStamp: false, mode: 'pages',
    } as unknown as PdfV2Input;
    const d = doc();
    const spy = jest.spyOn(d, 'text');
    for (const p of layoutV2(d, input, '#000')) { d.addPage({ size: [A5.w, A5.h], margin: 0 }); for (const dr of p.draws) dr.draw(d, dr.y); }
    d.end();
    return spy.mock.calls.map(([s]) => String(s));
  };

  it('черновик исключает двойной список, выпущенный сохраняет прежнюю печать', async () => {
    const sheet = [{ word: 'Модуль', label: 'Текущий', qty: 2 }];
    const legacy = [{ name: 'Исторический', qty: 4 }];
    expect((await sheetOf(sheet, 'draft', legacy)).some((s) => s.includes('Исторический'))).toBe(true);
    expect((await sheetOf(sheet, 'draft', [{ name: 'Текущий', qty: 2 }])).some((s) => s.includes('Состав изделия: модули'))).toBe(false);
    expect((await sheetOf(null, 'draft', legacy)).some((s) => s.includes('Исторический'))).toBe(true);
    expect((await sheetOf(sheet, 'issued', legacy)).some((s) => s.includes('Исторический'))).toBe(true);
  });
  it('прямые дети и деталь модуля; без дерева раздел «Состав изделия» не появляется', async () => {
    const lines = await sheetOf([{
      word: 'Модуль', label: 'М-1', qty: 1, unit: 'шт',
      children: [{ word: 'Деталь', label: 'Стойка', qty: 2, unit: 'шт' }],
    }]);
    expect(lines.some((s) => s.endsWith('Состав изделия'))).toBe(true);
    expect(lines).toContain('1. Модуль: М-1 · Количество: 1 шт');
    expect(lines).toContain('1.1. Деталь: Стойка · Количество: 2 шт');
    expect((await sheetOf(null)).some((s) => s.includes('Состав изделия'))).toBe(false);
  });
});

describe('C095: проверка модулей', () => {
  it('чистит и пропускает верные', () => {
    expect(parseModules([{ name: ' Прямой ', dims: '', qty: '50' }])).toEqual([{ name: 'Прямой', qty: 50 }]);
    expect(parseModules(null)).toEqual([]);
  });
  it('ошибки по-русски с номером модуля', () => {
    expect(() => parseModules([{ name: 'А', qty: 1 }, { name: '', qty: 1 }])).toThrow('Модуль 2: укажите название');
    expect(() => parseModules([{ name: 'А', qty: 0 }])).toThrow('Модуль 1: количество — целое от 1 до 10000');
    expect(() => parseModules([{ name: 'А', qty: 1.5 }])).toThrow('Модуль 1: количество — целое от 1 до 10000');
    expect(() => parseModules(Array.from({ length: 21 }, () => ({ name: 'А', qty: 1 })))).toThrow('Не больше 20 модулей');
  });
  it('умолчания изделия: modules сохраняются, пустой список — поля нет', () => {
    expect(normalizePassportDefaults({ modules: [{ name: 'Прямой', qty: 50 }] }).modules).toEqual([{ name: 'Прямой', qty: 50 }]);
    expect(normalizePassportDefaults({ modules: [] }).modules).toBeUndefined();
  });
});
