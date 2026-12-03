import { PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import PDFKit from 'pdfkit';
import sharp from 'sharp';
import { PassportOrderPages } from './passport-order-pages';
import { suppressAttachedMarks, type AttachmentMarks } from './passport-attached-marks';

const key = PDFName.of;
const assets: AttachmentMarks = { hide: [] };
let signed: Buffer;
const png = (width: number, height: number, r: number) => sharp({ create: { width, height, channels: 4, background: { r, g: 25, b: 76, alpha: 0.6 } } }).png().toBuffer();

async function original() {
  const d = new PDFKit({ size: 'A5' });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    d.on('data', chunk => chunks.push(chunk)); d.on('end', () => resolve(Buffer.concat(chunks))); d.on('error', reject);
  });
  d.text('Passport').image(assets.sign!, 80, 296, { fit: [80, 40] })
    .image(assets.seal!, 118, 302, { fit: [104, 104] }).addPage().text('Specification').end();
  return result;
}

describe('Выбор реквизитов у готового паспорта', () => {
  beforeAll(async () => {
    assets.sign = await png(30, 12, 3);
    assets.seal = await png(24, 24, 240);
    signed = await original();
  });

  const choices: AttachmentMarks['hide'][] = [[], ['seal'], ['sign'], ['seal', 'sign']];
  it.each(choices.map(hide => ({ hide })))('скрывает выбранные объекты $hide', async ({ hide }) => {
    const pack = await PassportOrderPages.create('Проверка');
    await pack.append(signed, { ...assets, hide });
    const output = await PDFDocument.load(await pack.save());
    expect(output.getPageCount()).toBe(2);
    const widths = output.context.enumerateIndirectObjects().flatMap(([, obj]) =>
      obj instanceof PDFRawStream && obj.dict.get(key('ColorSpace'))?.toString() === '/DeviceRGB'
        ? [Number(obj.dict.get(key('Width')))] : []);
    expect(widths.sort()).toEqual([...(hide.includes('seal') ? [] : [24]), ...(hide.includes('sign') ? [] : [30])].sort());
  });

  it('отказывает, когда два листа ссылаются на общий словарь реквизитов', async () => {
    const pdf = await PDFDocument.load(signed);
    const [first, second] = pdf.getPages();
    second.node.set(key('Resources'), first.node.get(key('Resources'))!);
    await expect(suppressAttachedMarks(pdf, { ...assets, hide: ['seal'] })).rejects.toThrow();
    const images = first.node.Resources()!.lookup(key('XObject'), PDFDict).values();
    expect(images.every(ref => (pdf.context.lookup(ref) as PDFRawStream).dict.get(key('Subtype'))?.toString() === '/Image')).toBe(true);
  });

  it('отказывает при неподдерживаемом вложенном Form XObject', async () => {
    const pdf = await PDFDocument.load(signed);
    const objects = pdf.getPage(0).node.Resources()!.lookup(key('XObject'), PDFDict);
    objects.set(key('Nested'), pdf.context.register(pdf.context.formXObject([])));
    await expect(suppressAttachedMarks(pdf, { ...assets, hide: ['sign'] })).rejects.toThrow();
  });

  it('картинка тех же размеров с другими пикселями не подтверждает реквизит', async () => {
    const pdf = await PDFDocument.load(signed);
    await expect(suppressAttachedMarks(pdf, { hide: ['seal'], seal: await png(24, 24, 100) })).rejects.toThrow();
  });
});
