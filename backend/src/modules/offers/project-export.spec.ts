import ExcelJS from 'exceljs';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFRawStream } from 'pdf-lib';
import { zoneOf } from './offer-layout';
import sharp from 'sharp';
import { projectClientExcel, projectExcel, ProjectExport, projectPdf, projectPrice, projectTotal } from './project-export';

function sample(count = 1): ProjectExport {
  return {
    title: 'Ведомость', customer: 'Заказчик', revision: 1, issues: ['Служебное замечание'],
    companies: [{ name: 'Фирма', markupPct: 10 }],
    lines: Array.from({ length: count }, (_, i) => ({
      sourceKey: 'ключ-' + i, sourceNo: i === 9 ? '9' : String(i + 1), article: 'Т-34', name: 'Скамья ' + i,
      description: 'Скамья ' + i + '\nРазмер 96×100×120 см', unit: 'шт.', quantity: 1.5, basePrice: 100, markupPct: 10,
      priceSource: 'Закупка', priceUrl: 'https://example.org/cost', review: 'Внутренний комментарий', issues: ['Служебный текст'],
    })),
  };
}

async function openExcel(data: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(data).buffer);
  return book;
}

describe('КП из проекта', () => {
  it('округляет каждую наценку и итог до копеек', () => {
    expect(projectPrice(0.05, 10, 10)).toBe(0.07);
    expect(projectPrice(100, -50, 12.35)).toBe(56.18);
    expect(projectPrice(100.01, 0, 0)).toBe(100.01);
    expect(projectTotal(0.01, 0.5)).toBe(0.01);
    expect(projectTotal(0.5, 0.009)).toBe(0);
  });

  it('сохраняет порядок 42 позиций, два одинаковых номера, разные ключи и 42 иллюстрации для каждой фирмы', async () => {
    const d = sample(42);
    d.companies.push({ name: 'Фирма / 2', markupPct: 0 });
    const image = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#778899' } }).png().toBuffer();
    for (const row of d.lines) row.image = image;
    const book = await openExcel(await projectExcel(d));
    expect(book.worksheets).toHaveLength(2);
    for (const [index, sheet] of book.worksheets.entries()) {
      expect(sheet.getImages().map(i => i.range.tl.nativeRow)).toEqual(d.lines.map((_, i) => i + 6));
      for (const [i, line] of d.lines.entries()) {
        const row = sheet.getRow(i + 7);
        expect(row.getCell(1).value).toBe(line.sourceNo);
        expect(row.getCell(3).value).toBe(line.description);
        expect(row.getCell(11).value).toMatchObject({ text: 'Закупка\n' + line.sourceKey, hyperlink: line.priceUrl });
      }
      expect(sheet.getCell('G7').formula).toContain('ROUND(ROUND(I7*(1+J7),2)*(1+$J$4),2)');
      expect(sheet.getCell('H49').result).toBe((index ? 165 : 181.5) * 42);
    }
  });

  it('без компаний создаёт один расчёт, не смешивает пропуски с нулевой наценкой', async () => {
    const d = sample(2);
    d.companies = [];
    d.lines[0].basePrice = null;
    d.lines[0].markupPct = d.lines[1].markupPct = 0;
    const { worksheets } = await openExcel(await projectExcel(d));
    expect(worksheets).toHaveLength(1);
    const sheet = worksheets[0];
    expect(sheet.getCell('J7').value).toBeNull();
    expect(sheet.getCell('J8').value).toBe(0);
    expect(sheet.getCell('G7').result).toBeFalsy();
    expect(sheet.getCell('H9').result).toBe(150);
  });

  it('для заказчика выводит только продажные цены и формулы итогов без служебных данных', async () => {
    const d = sample();
    d.lines[0].name = '=1+2';
    const book = await openExcel(await projectClientExcel(d));
    expect(book.worksheets).toHaveLength(1);
    const sheet = book.worksheets[0];
    expect(sheet.columnCount).toBe(8);
    expect(sheet.columns.some(column => column.hidden)).toBe(false);
    expect(sheet.getCell('C7').text).toMatch(/^=1\+2/);
    expect(sheet.getCell('C7').formula).toBeUndefined();
    expect(sheet.getCell('G7').value).toBe(121);
    expect(sheet.getCell('H7').formula).toContain('ROUND(G7*F7,2)');
    expect(sheet.getCell('H8').result).toBe(181.5);
    expect(JSON.stringify(sheet.getSheetValues())).not.toMatch(/Закупка|example|ключ-|Внутренний|Служебн|Наценка|База|проверк/i);
  });

  it('допускает неполные цены только для проверки и не выдаёт клиенту вторую фирму', async () => {
    const d = sample(2);
    d.lines[0].basePrice = null;
    d.lines.forEach(row => row.article = '');
    await expect(projectClientExcel(d)).rejects.toThrow('цены');
    const sheet = (await openExcel(await projectClientExcel(d, true))).worksheets[0];
    expect(sheet.getCell('A5').text).toContain('Для проверки');
    expect(sheet.getCell('C7').text).toContain('Размер');
    expect(sheet.getCell('G7').value).toBeNull();
    expect(sheet.getCell('H9').result).toBe(181.5);
    d.companies.push({ name: 'Вторая', markupPct: 0 });
    await expect(projectClientExcel(d, true)).rejects.toThrow('одна фирма');
    await expect(projectPdf(d, true)).rejects.toThrow('одну фирму');
  });

  it('переносит длинный текст без повторения количества и суммы, в PDF для заказчика нет ссылок', async () => {
    const d = sample();
    d.lines[0].description = 'Ш'.repeat(1000);
    const sheet = (await openExcel(await projectExcel(d))).worksheets[0];
    const parts = sheet.getRows(7, sheet.rowCount - 7)!;
    expect(parts.map(row => row.getCell(3).text).join('')).toBe('Скамья 0\n' + d.lines[0].description);
    expect(parts.filter(row => row.getCell(6).value)).toHaveLength(1);
    expect(parts.every(row => row.height <= 409)).toBe(true);
    d.lines[0].description = 'Длина 1 м\n'.repeat(95);
    const internal = await PDFDocument.load(await projectPdf(d));
    const preview = await PDFDocument.load(await projectPdf(d, true));
    expect(preview.getPageCount()).toBeGreaterThan(1);
    const links = (doc: PDFDocument) => doc.getPages().some(page => page.node.Annots()?.size());
    expect(links(internal)).toBe(true);
    expect(links(preview)).toBe(false);
  });

  it('помещает таблицу в безопасные зоны первого и следующих бланков, не обрезает заголовки', async () => {
    const background = (color: string) => sharp({ create: { width: 120, height: 170, channels: 3, background: color } }).jpeg().toBuffer();
    const d = sample(15);
    const zones = {
      first: { jpeg: await background('#AABBCC'), textTop: 0.21, textBottom: 0.73 },
      next: { jpeg: await background('#FFEEDD'), textTop: 0.06, textBottom: 0.82 },
    };
    const pdf = await PDFDocument.load(await projectPdf(d, true, zones));
    expect(pdf.getPageCount()).toBeGreaterThan(2);
    for (const [i, page] of pdf.getPages().entries()) {
      const stream = page.node.Contents();
      expect(stream).toBeInstanceOf(PDFRawStream);
      const commands = inflateSync((stream as PDFRawStream).getContents()).toString('ascii');
      expect(commands).toContain(i ? '/I2 Do' : '/I1 Do');
      const zone = zoneOf(i, zones);
      const boxes = [...commands.matchAll(/^[\d.]+ ([\d.]+) [\d.]+ ([\d.]+) re$/gm)];
      expect(boxes.length).toBeGreaterThan(3);
      for (const [, y, height] of boxes) {
        expect(Number(y)).toBeGreaterThanOrEqual(zone.top - 0.001);
        expect(Number(y) + Number(height)).toBeLessThanOrEqual(zone.bottom);
      }
    }
    await expect(projectPdf(d, true, { first: { textTop: 0.9, textBottom: 0.93 } })).rejects.toThrow('бланке');
  });
});
