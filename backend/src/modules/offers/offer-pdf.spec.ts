import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import PDFKit from 'pdfkit';
import { OFFER_BLOCKS } from './dto';
import { OfferGeometry } from './offer-geometry';
import { newOfferPageMap, renderOfferPdf, money, rub } from './offer-pdf';

const item = (n: number) => ({ productName: `Урна «Парк» № ${n}`, productSku: `U-${n}`, color: 'серый', quantity: 2, unit: 'шт', unitPrice: 1500.5, total: 3001 });

describe('КП: PDF', () => {
  it.each(['classic', 'compact', 'photo'] as const)('макет %s сохраняет составной номер и выравнивает строку', async pdfStyle => {
    const geometry = new OfferGeometry();
    const text = jest.spyOn(PDFKit.prototype, 'text');
    try {
      await renderOfferPdf({ pdfStyle, geometry, number: 'КП-0184/А-2', date: '2026-12-18', customer: 'Школа',
        items: [{ ...item(1), rowMm: 35, description: 'Сталь' }], total: 3001, vatMode: 'without', vatRate: 0,
        bg1: null, bg2: null, photos: new Map() });
      const printed = text.mock.calls.map(([s]) => String(s));
      expect(printed).toContain(pdfStyle === 'compact' ? 'Исх. № КП-0184/А-2' : '№ КП-0184/А-2');
      const rect = (key: string) => geometry.pages[0].find(r => r.key === key)!;
      if (pdfStyle === 'classic') {
        expect(rect('description').x).toBeCloseTo(rect('productName').x + rect('productName').w, 0);
        const row = rect('row');
        const no = text.mock.calls.find(([s]) => s === '1')!;
        expect(Math.abs(Number(no[2]) + 5 - row.y - row.h / 2)).toBeLessThan(2);
      }
    } finally { text.mockRestore(); }
  });
  it.each(['classic', 'compact', 'photo'] as const)('макет %s сохраняет зоны редактирования при разрыве и длинных ценах', async (pdfStyle) => {
    const jpeg = await sharp({ create: { width: 100, height: 50, channels: 3, background: '#102030' } }).jpeg().toBuffer();
    const geometry = new OfferGeometry(), pageMap = newOfferPageMap();
    await renderOfferPdf({
      pdfStyle, geometry, pageMap, number: 'КП-1', companyName: 'Фирма', date: '2026-12-18', customer: 'Школа', terms: 'Оплата',
      items: [{ ...item(1), unitPrice: 123456789.5, total: 246913579, photoMm: 25, description: 'Большая строка '.repeat(15) },
        { ...item(2), pageBreakBefore: true }],
      total: 246916580, vatMode: 'with', vatRate: 22, bg1: jpeg, bg2: null, photos: new Map([[0, jpeg]]),
      zones: { first: { textTop: 0.18, textBottom: 0.84 } },
    });
    expect(pageMap.rows).toEqual([1, 2]);
    expect(pageMap.blocks.terms).toBe(2);
    const rect = (key: string) => geometry.pages[0].find((r) => r.key === key)!;
    expect(rect('date').y).toBeGreaterThan(150);
    expect(rect('photo').w).toBeCloseTo(25 * 72 / 25.4, 0);
    expect(rect('photo').x > rect('productName').x).toBe(pdfStyle === 'compact');
    const desc = rect('description'), price = rect('unitPrice');
    if (pdfStyle !== 'classic') expect(price.y).toBeGreaterThanOrEqual(desc.y + desc.h - 1);
    else expect(price.x).toBeGreaterThanOrEqual(desc.x + desc.w - 1);
    if (pdfStyle === 'compact') expect(rect('customer').x).toBeGreaterThan(300);
    else expect(rect('customer').x).toBeLessThan(80);
    expect(price.y + price.h).toBeCloseTo(rect('row').y + rect('row').h, 0);
  });

  it('формат денег', () => {
    expect(money(1234567.5)).toBe('1 234 567,50');
    expect(money(null)).toBe('');
  });

  it('итог в рублях: целое без копеек, дробное — с копейками', () => {
    expect(rub(680000)).toBe('680 000 ₽');
    expect(rub(122622.95)).toBe('122 622,95 ₽');
  });

  it('40 строк без фонов — валидный PDF на нескольких страницах', async () => {
    const buf = await renderOfferPdf({
      number: 'КП-2026-001', date: '2026-10-30', validUntil: '2026-11-15', customer: 'ООО «Школа»', companyName: 'СпортИН-ЮГ',
      items: Array.from({ length: 40 }, (_, i) => item(i + 1)), total: 120040, prepaymentPercent: 50, productionDays: 14, deliveryDays: 3,
      vatMode: 'with', vatRate: 22, delivery: 'included', objectName: 'Мостик 5×2 м, проезд 4', terms: 'Оплата по счёту.', notes: 'Монтаж отдельно', bg1: null, bg2: null, photos: new Map(),
    });
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
    const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(3);
  });

  it('узкий второй бланк принимает только итог, явный разрыв перед высокой строкой остаётся обязательным', async () => {
    const pageMap = newOfferPageMap(), geometry = new OfferGeometry();
    const items = [21, 60].map((rowMm, i) => ({ ...item(i + 1), rowMm }));
    const input = {
      pdfStyle: 'classic' as const, number: '354', date: '2026-12-22', customer: 'Учебный', companyName: 'Фирма', objectName: 'Школа',
      items, total: 6002, vatMode: 'without' as const, vatRate: 0, bg1: null, bg2: null, photos: new Map(),
      zones: { first: { textTop: 0.1, textBottom: 0.8 }, next: { textTop: 0.3, textBottom: 0.5 } },
      layout: { blocks: [...OFFER_BLOCKS], header: { gapMm: 40 }, table: { gapMm: 39 } },
    };
    const pdf = await renderOfferPdf({ ...input, pageMap, geometry });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pageMap.rows).toEqual([1, 1]);
    expect(geometry.pages[1].some(r => r.key === 'total' && r.row == null)).toBe(true);
    expect(geometry.pages[1].some(r => r.key === 'table' || r.key === 'row')).toBe(false);
    await expect(async () => renderOfferPdf({ ...input, items: [items[0], { ...items[1], pageBreakBefore: true }] }))
      .rejects.toThrow('Строка 2 не помещается на бланке');
  });

  it('зона бланка сдвигает текст: узкая зона даёт больше страниц', async () => {
    const base = { number: 'КП-1', date: '2026-11-06', customer: 'ООО «Школа»', items: Array.from({ length: 12 }, (_, i) => item(i + 1)), total: 1, vatMode: 'without' as const, vatRate: 22, bg1: null, bg2: null, photos: new Map() };
    const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    const wide = await renderOfferPdf(base);
    const narrow = await renderOfferPdf({ ...base, zones: { first: { textTop: 0.4, textBottom: 0.5 }, next: { textTop: 0.4, textBottom: 0.5 } } });
    expect(pages(narrow)).toBeGreaterThan(pages(wide));
  });

  it('карта отражает реальные размеры фотографии, ячеек и таблицы, не меняя прежние печатные потоки PDF', async () => {
    const jpeg = await sharp({ create: { width: 100, height: 50, channels: 3, background: '#102030' } }).jpeg().toBuffer();
    const base = { number: 'КП-1', date: '2026-11-06', customer: 'Школа', objectName: 'Парк', terms: 'Оплата',
      items: [{ ...item(1), photoMm: 30, description: 'Монтаж на площадке' }],
      total: 3001, vatMode: 'without' as const, vatRate: 22, bg1: null, bg2: null, photos: new Map([[0, jpeg]]) };
    const original = await renderOfferPdf(base);
    const geometry = new OfferGeometry();
    const same = await renderOfferPdf({ ...base, geometry, layout: { blocks: [...OFFER_BLOCKS], texts: [] } });
    const streams = (p: Buffer) => p.toString('latin1').match(/\bstream\r?\n[\s\S]*?\r?\nendstream/g);
    expect(streams(same)).toEqual(streams(original));
    const rect = (key: string) => geometry.pages[0].find((r) => r.key === key)!;
    expect(rect('photo').w).toBeCloseTo(30 * 72 / 25.4, 0);
    expect(rect('photo').h).toBeCloseTo(rect('photo').w / 2, 0);
    expect(rect('photo').y).toBeGreaterThan(rect('row').y);
    expect(rect('description').y).toBeGreaterThan(rect('productName').y);
    expect(rect('date').x).toBeGreaterThan(rect('customer').x);
    expect(rect('table').w).toBe(rect('row').w);
    expect(rect('table').y).toBeLessThan(rect('row').y);
    for (const key of ['unit', 'unitPrice', 'quantity', 'total']) {
      expect(rect(key)).toMatchObject({ row: 0, h: rect('row').h, y: rect('row').y });
    }
  });

  describe('граница печатного абзаца', () => {
    const symbol = String.fromCodePoint(0x1df12);
    const render = async (notes: string) => renderOfferPdf({
      pdfStyle: 'classic', number: 'TEST', date: '2026-12-22', customer: 'Клиент', notes,
      items: [item(1)], total: 3001, vatMode: 'without', vatRate: 0, bg1: null, bg2: null, photos: new Map(),
      layout: { blocks: ['notes'] }, zones: { first: { textTop: 0.1, textBottom: 0.3 }, next: { textTop: 0.15, textBottom: 0.55 } },
    });

    it('в длинном слове не разрывает пару ни при измерении, ни при печати', async () => {
      const word = 'W'.repeat(454) + 'i'.repeat(6) + symbol + 'W'.repeat(50);
      const text = jest.spyOn(PDFKit.prototype, 'text');
      const height = jest.spyOn(PDFKit.prototype, 'heightOfString');
      try {
        await render(word);
        const parts = text.mock.calls.map(([s]) => String(s)).filter(s => /[Wi\uD800-\uDFFF]/.test(s));
        expect(parts.join('')).toBe(word);
        for (const piece of [...parts, ...height.mock.calls.map(([s]) => String(s))]) {
          expect(piece).not.toMatch(/[\uD800-\uDFFF]/u);
        }
      } finally { height.mockRestore(); text.mockRestore(); }
    });

    it.each([
      { notes: symbol + 'ЖЖ', limit: 2, expected: [symbol, 'ЖЖ'] },
      { notes: 'ЖЖ ЖЖЖ', limit: 4, expected: ['ЖЖ', 'ЖЖЖ'] },
      { notes: 'ЖЖ' + symbol + 'Ж', limit: 3, expected: ['ЖЖ', symbol + 'Ж'] },
      { notes: symbol + 'Ж', limit: 1, expected: [] },
    ])('перенос при вместимости $limit единиц UTF-16', async ({ notes, limit, expected }) => {
      // Задаём границу независимо от установленного шрифта, печать оставляем настоящей.
      const original = PDFKit.prototype.heightOfString;
      const sample = (s: string) => /^[Ж \uD800-\uDFFF]+$/.test(s);
      const height = jest.spyOn(PDFKit.prototype, 'heightOfString').mockImplementation(function (this: PDFKit.PDFDocument, s, options) {
        return sample(String(s)) ? (String(s).length <= limit ? 10 : 1000) : original.call(this, s, options);
      });
      const text = jest.spyOn(PDFKit.prototype, 'text');
      try {
        if (expected.length) await render(notes);
        else await expect(render(notes)).rejects.toThrow('Недостаточно места для текста на бланке');
        expect(text.mock.calls.map(([s]) => String(s)).filter(sample)).toEqual(expected);
      } finally { text.mockRestore(); height.mockRestore(); }
    });
  });

  it('продолжает свободный текст на нескольких листах и сохраняет порядок других блоков', async () => {
    const geometry = new OfferGeometry(), pageMap = newOfferPageMap();
    await renderOfferPdf({ geometry, pageMap, number: 'КП-1', date: '2026-11-06', customer: 'Школа',
      items: [item(1)], total: 3001, vatMode: 'without', vatRate: 0, bg1: null, bg2: null, photos: new Map(),
      zones: { first: { textTop: 0.2, textBottom: 0.32 }, next: { textTop: 0.2, textBottom: 0.32 } },
      layout: { blocks: ['text:before', 'table', 'text:after', 'info', 'terms', 'notes'],
        texts: [{ id: 'before', text: 'Строка текста перед таблицей. '.repeat(55) }, { id: 'after', text: 'Текст после таблицы' }] } });
    const pagesWithText = geometry.pages.filter((page) => page.some((r) => r.key === 'text:before'));
    expect(pagesWithText.length).toBeGreaterThan(1);
    expect(pageMap.blocks['text:before']).toBe(1);
    expect(pageMap.blocks.table).toBeGreaterThanOrEqual(pagesWithText.length);
    expect(pageMap.blocks['text:after']).toBeGreaterThanOrEqual(pageMap.rows[0]);
  });

  it('для 300 строк передаёт ограниченный заголовок, а геометрию выбранного листа можно получить отдельно', async () => {
    const geometry = new OfferGeometry();
    await renderOfferPdf({ geometry, number: 'КП-1', date: '2026-11-06', customer: 'Школа',
      items: Array.from({ length: 300 }, (_, k) => ({ ...item(k), rowMm: 9 + k % 17 })),
      total: 1, vatMode: 'without', vatRate: 22, bg1: null, bg2: null, photos: new Map() });
    const unpack = (str: string) => JSON.parse(gunzipSync(Buffer.from(str, 'base64')).toString());
    const complete = unpack(geometry.header(900));
    expect(complete).toMatchObject({ paged: true, pages: [] });
    const key = String(geometry.pages.length);
    const selected = unpack(geometry.header(900, key));
    expect(selected.pages[0]).toEqual(geometry.pages[geometry.pages.length - 1]);
    expect(selected.revision).toBe(complete.revision);
    expect(geometry.pages.every((_, n) => geometry.header(900, String(n + 1)).length < 2200)).toBe(true);
  });
});
