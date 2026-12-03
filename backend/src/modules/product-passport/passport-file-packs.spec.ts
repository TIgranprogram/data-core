import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { PDFDocument, degrees } from 'pdf-lib';
import { PassportPdfService } from './passport-pdf.service';
import { storePrintPdf } from './passport-print-file';
import * as printFiles from './passport-print-file';
import { ProductPassportService } from './product-passport.service';

async function original(...widths: number[]) {
  const pdf = await PDFDocument.create();
  for (const width of widths) {
    const page = pdf.addPage([width, 260]);
    page.setRotation(degrees(90));
    page.drawText('Original ' + width);
  }
  return Buffer.from(await pdf.save());
}

const passport = (id: string) => ({ _id: id, status: 'issued', passportNumber: id, name: 'Изделие ' + id });
function pdfService(items: Record<string, unknown>[]) {
  const markIssued = jest.fn();
  const service = new PassportPdfService({ issuedOfOrder: async () => ({ items, orderNo: '36-26' }), markIssued } as never, { fromSnapshot: async () => ({}) } as never, {} as never);
  return { service, markIssued };
}

describe('Готовые файлы в общем PDF и ZIP', () => {
  let dir: string;
  const previous = process.env.UPLOAD_DIR;
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'passport-packs-')); process.env.UPLOAD_DIR = dir; });
  afterAll(async () => {
    if (previous === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });

  it('шесть выбранных, из них пять файлов: порядок позиций, страницы и их поворот сохранены', async () => {
    const rows = await Promise.all([101, 102, 103, 104, 105].map(async (width) => ({
      ...passport(String(width)), printFile: await storePrintPdf(await original(width, width + 50), width + '.pdf'),
    })));
    const site = { ...passport('site'), presentationVersion: 1, variant: 'short', passportCategory: 'BLG',
      textSnapshot: { sections: [], description: 'Паспорт площадки' },
      printSnapshot: { effectiveImages: [], standardImages: [], readiness: { requiredImages: [] }, org: { name: 'Фирма' } } };
    const { service, markIssued } = pdfService([rows[0], site, ...rows.slice(1)]);
    const options = { readOnly: true, mode: 'print' as const, stamp: true, mono: true };
    const result = await service.orderPdf('order', options, [...rows.map(r => r._id).reverse(), site._id]);
    expect(result).toMatchObject({ count: 6, failed: [], skipped: [] });
    const pages = (await PDFDocument.load(result.buf)).getPages();
    const widths = pages.map(p => p.getWidth());
    expect(widths.slice(0, 2)).toEqual([101, 151]);
    expect(widths.slice(-8)).toEqual([102, 152, 103, 153, 104, 154, 105, 155]);
    const generated = pages.slice(2, -8);
    expect(generated.length).toBeGreaterThan(0);
    expect(generated.every(p => p.getWidth() > p.getHeight())).toBe(true);
    expect(pages.filter(p => p.getRotation().angle === 90)).toHaveLength(10);
    expect(markIssued).not.toHaveBeenCalled();
    const subset = await service.orderPdf('order', {}, ['105', '101']);
    expect(subset.count).toBe(2);
    expect((await PDFDocument.load(subset.buf)).getPages().map(p => p.getWidth())).toEqual([101, 151, 105, 155]);
    expect(markIssued.mock.calls).toEqual([['101'], ['105']]);
  });

  it('заказ с явным отказом от реквизита и неопознанным PDF не выдаётся частично', async () => {
    const raw = await original(120);
    const item = { ...passport('73'), printFile: await storePrintPdf(raw, 'original.pdf') };
    const generated = { ...passport('74'), presentationVersion: 1, variant: 'short', passportCategory: 'BLG',
      textSnapshot: { sections: [] }, printSnapshot: { effectiveImages: [], standardImages: [], readiness: { requiredImages: [] } } };
    const { service, markIssued } = pdfService([generated, item]);
    await expect(service.orderPdf('order', { stamp: true, sign: false })).rejects.toThrow('Паспорт № 73');
    expect(markIssued).not.toHaveBeenCalled();
    const unchanged = await printFiles.readPrintFile(item);
    expect(unchanged?.buf).toEqual(raw);
  });

  it('пропавший и оборванный файл сообщаются по экземпляру, отметку получает только собранный', async () => {
    const bytes = await original(120);
    const { service, markIssued } = pdfService([
      { ...passport('ok'), printFile: await storePrintPdf(bytes, 'ok.pdf') },
      { ...passport('missing'), printFile: { path: '/uploads/passport/absent.pdf' } },
      { ...passport('broken'), printFile: await storePrintPdf(bytes.subarray(0, -12), 'broken.pdf') },
    ]);
    const result = await service.orderPdf('o');
    expect(result.count).toBe(1);
    expect(result.failed).toMatchObject([{ id: 'missing', reason: expect.stringContaining('не найден') }, { id: 'broken', reason: expect.stringContaining('целостность') }]);
    expect(markIssued.mock.calls).toEqual([['ok']]);
    await expect(service.orderPdf('o', {}, ['broken'])).rejects.toMatchObject({ response: { failed: [{ id: 'broken' }] } });
  });

  it('публичный список скрывает путь, ZIP по тем же данным содержит точные байты исходника', async () => {
    const bytes = await original(155);
    const row = { ...passport('155'), printFile: await storePrintPdf(bytes, 'own.pdf') };
    const duplicate = { ...row, _id: 'another' };
    const cursor = { setOptions: () => cursor, sort: () => cursor, lean: () => cursor, exec: async () => [row, duplicate] };
    const passports = new ProductPassportService({ find: () => cursor } as never, {} as never, { db: {} } as never);
    jest.spyOn(passports, 'installs').mockResolvedValue(new Map());
    jest.spyOn(passports, 'categoryRules').mockResolvedValue(new Map());
    const list = await passports.list({ forPrint: true });
    expect(list.items[0].printFile).toEqual({ name: 'own.pdf', hasFile: true });
    expect(JSON.stringify(list)).not.toContain(row.printFile.path);
    const pdfs = new PassportPdfService(passports, {} as never, {} as never);
    const zip = await pdfs.zip({}, { readOnly: true });
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const offset = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
    expect(zip.toString('utf8', 30, offset)).toBe('Паспорт_155_Изделие 155.pdf');
    expect(zip.subarray(offset, offset + zip.readUInt32LE(18))).toEqual(bytes);
    const second = offset + bytes.length;
    expect(zip.toString('utf8', second + 30, second + 30 + zip.readUInt16LE(second + 26))).toBe('Паспорт_155_Изделие 155 (2).pdf');
  });

  it('слишком большой ZIP: 413 без отметок, суммируются файлы и созданные сайтом PDF', async () => {
    const data = Buffer.alloc(20 * 1024 * 1024);
    const read = jest.spyOn(printFiles, 'readPrintFile').mockImplementation(async row =>
      row._id === 'site' ? null : { buf: data, filename: 'a.pdf' });
    try {
      const rows = ['1', '2', '3', '4', '5', '6', 'site'].map(passport);
      const markIssued = jest.fn();
      const service = new PassportPdfService({ rowsForZip: async () => rows, markIssued } as never, {} as never, {} as never);
      Object.assign(service, { withText: async () => rows[6], render: async () => data });
      await expect(service.zip({}, {})).rejects.toMatchObject({ status: 413 });
      expect(markIssued).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });
});
