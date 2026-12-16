import { BadRequestException } from '@nestjs/common';
import archiver from 'archiver';
import { buffer } from 'node:stream/consumers';
import sharp from 'sharp';
import { parseOfferProject } from './project-import';

const line = { sourceKey: 'row-1', sourceNo: '9', name: 'Скамья', unit: 'шт', quantity: 1.125 };
const manifest = { schema: 'tiit.offer.v1', projectKey: 'project', revision: 1, title: 'Проект', lines: [line] };
const pdf = Buffer.from('%PDF-1.7\n%%EOF\n');
const entry = (data: unknown = manifest) => ['manifest.json', JSON.stringify(data)] as const;

async function zip(...files: (readonly [string, string | Buffer])[]) {
  const stream = archiver('zip');
  const bytes = buffer(stream);
  for (const [name, content] of files) stream.append(content, { name });
  await stream.finalize();
  return bytes;
}

describe('C337 · комплект проекта КП', () => {
  it('сохраняет два №9, пустую цену, нулевую наценку, общее фото и исходные документы', async () => {
    const png = await sharp({ create: { width: 1100, height: 55, channels: 4, background: '#ffffff00' } }).png().toBuffer();
    const image = 'images/001.png';
    const rows = [
      { ...line, image, priceUrl: 'https://example.org/catalog?a=1', basePrice: 124.55, markupPct: 0 },
      { ...line, image, sourceKey: 'row-2', article: null, basePrice: null, markupPct: '', review: 'Проверить' },
    ];
    const doc = await zip(['[Content_Types].xml', '<Types/>'], ['word/document.xml', '<document/>']);
    const archive = await zip(entry({ ...manifest, lines: rows }), [image, png], ['documents/ПЗУ.pdf', pdf]);
    const originalname = Buffer.from('Ведомость.docx').toString('latin1');
    const result = await parseOfferProject(archive, [{ originalname, buffer: doc }]);
    expect(result).toMatchObject({ title: manifest.title, revision: 1, projectKey: 'project' });
    expect(result.documents).toEqual([{ name: 'ПЗУ.pdf', buffer: pdf }, { name: 'Ведомость.docx', buffer: doc }]);
    expect(result.lines).toMatchObject([
      { ...line, priceUrl: 'https://example.org/catalog?a=1', basePrice: 124.55, markupPct: 0 },
      { sourceNo: '9', sourceKey: 'row-2', basePrice: null, markupPct: 0, review: 'Проверить', article: '' },
    ]);
    expect(await sharp(result.lines[0].image).metadata()).toMatchObject({ format: 'jpeg', width: 1000, height: 50 });
    expect(result.lines[1].image).toEqual(result.lines[0].image);
  });

  it('различает пустую цену и заданную наценку без фото', async () => {
    const archive = await zip(entry({ ...manifest, lines: [{ ...line, image: null, basePrice: '', markupPct: -50 }] }));
    const result = await parseOfferProject(archive, []);
    expect(result.lines[0]).toMatchObject({ basePrice: null, markupPct: -50 });
    expect(result.lines[0].image).toBeUndefined();
  });

  it.each([
    { schema: 'tiit.offer.v2' }, { revision: 0 }, { revision: 1.5 }, { projectKey: ' ' }, { title: '' },
    { lines: [] }, { lines: [line, line] }, { lines: Array(201).fill(line) }, { lines: [null] },
  ])('отклоняет ошибку манифеста №%#', async patch => {
    await expect(parseOfferProject(await zip(entry({ ...manifest, ...patch })), [])).rejects.toThrow(BadRequestException);
  });

  it.each([
    { quantity: 0 }, { quantity: '5' }, { quantity: 1.2345 }, { quantity: 1_000_001 }, { name: ' ' },
    { sourceKey: '' }, { sourceNo: 9 }, { article: 'a'.repeat(101) }, { basePrice: -1 }, { basePrice: 0 },
    { basePrice: 10.001 }, { basePrice: '20' }, { markupPct: -50.01 }, { markupPct: 200.01 },
    { markupPct: 0.001 }, { review: true }, { productId: 'посторонний код' },
    { image: 'images/404.png' }, { image: '../images/001.png' }, { image: 'https://example.org/img.png' },
    { priceUrl: 'javascript:alert(1)' }, { priceUrl: 'https://a:b@example.org' }, { priceUrl: '//example.org' },
  ])('отклоняет ошибку строки №%#', async patch => {
    const archive = await zip(entry({ ...manifest, lines: [{ ...line, ...patch }] }));
    await expect(parseOfferProject(archive, [])).rejects.toThrow(BadRequestException);
  });

  it.each([
    ['дубль', 'manifest.json'], ['дубль с другим регистром', 'MANIFEST.JSON'],
    ['чужой формат', 'documents/code.js'], ['подмена DOCX', 'documents/fake.docx'],
    ['лишняя картинка', 'images/unused.png'], ['подкаталог', 'documents/x/text.pdf'],
  ])('отклоняет %s', async (_, name) => {
    await expect(parseOfferProject(await zip(entry(), [name, pdf]), [])).rejects.toThrow(BadRequestException);
  });

  it('отклоняет неверный UTF-8 и повтор документа в multipart', async () => {
    const archive = await zip(entry(), ['documents/test.pdf', pdf]);
    for (const originalname of ['\xff.pdf', 'TEST.pdf', '..\\test.pdf', 'test.pdf:script.pdf']) {
      await expect(parseOfferProject(archive, [{ originalname, buffer: pdf }])).rejects.toThrow(BadRequestException);
    }
  });

  it('отклоняет вместо PNG векторный файл и испорченное изображение', async () => {
    const image = 'images/001.png';
    for (const bytes of [Buffer.from('<svg></svg>'), Buffer.from('89504e470d0a1a0a', 'hex')]) {
      const archive = await zip(entry({ ...manifest, lines: [{ ...line, image }] }), [image, bytes]);
      await expect(parseOfferProject(archive, [])).rejects.toThrow(BadRequestException);
    }
  });

  it('отклоняет подмену локального пути, выход за папку и символическую ссылку', async () => {
    const archive = await zip(entry());
    const pos = archive.indexOf(Buffer.from('PK\x01\x02'));
    const local = Buffer.from(archive);
    local.write('../', 30);
    await expect(parseOfferProject(local, [])).rejects.toThrow(BadRequestException);
    local.write('../', pos + 46);
    await expect(parseOfferProject(local, [])).rejects.toThrow(BadRequestException);
    archive.writeUInt32LE(0xa0000000, pos + 38);
    await expect(parseOfferProject(archive, [])).rejects.toThrow(BadRequestException);
  });

  it('проверяет CRC и ограничивает распаковку даже при заниженном размере каталога', async () => {
    const archive = await zip(entry());
    const pos = archive.indexOf(Buffer.from('PK\x01\x02'));
    const descriptor = archive.indexOf(Buffer.from('PK\x07\x08'));
    expect(descriptor).toBeGreaterThan(0);
    for (const [offset, value] of [[0, 0], [8, 1], [8, 100 * 1024 * 1024]]) {
      const forged = Buffer.from(archive);
      forged.writeUInt32LE(value, pos + 16 + offset);
      forged.writeUInt32LE(value, descriptor + 4 + offset);
      await expect(parseOfferProject(forged, [])).rejects.toThrow(BadRequestException);
    }
  });

  it('читает несжатый пакет с XLSX, не принимает коллизию имени и замену DOCX', async () => {
    const workbook = await zip(['[Content_Types].xml', '<Types/>'], ['xl/workbook.xml', '<workbook/>']);
    const stream = archiver('zip', { store: true });
    const data = buffer(stream);
    stream.append(entry()[1], { name: 'manifest.json' });
    stream.append(workbook, { name: 'documents/Цены.xlsx' });
    await stream.finalize();
    const archive = await data;
    const project = await parseOfferProject(archive, []);
    expect(project.documents).toEqual([{ name: 'Цены.xlsx', buffer: workbook }]);
    for (const originalname of ['цены.xlsx', 'Ведомость.docx']) {
      await expect(parseOfferProject(archive, [{ originalname, buffer: workbook }])).rejects.toThrow(BadRequestException);
    }
  });

  it('не принимает зашифрованный ZIP и второй файл поверх первого', async () => {
    const archive = await zip(entry(), ['documents/x.pdf', pdf]);
    const pos = archive.indexOf(Buffer.from('PK\x01\x02'));
    const encrypted = Buffer.from(archive);
    encrypted.writeUInt16LE(1, pos + 8);
    encrypted.writeUInt16LE(1, 6);
    await expect(parseOfferProject(encrypted, [])).rejects.toThrow(BadRequestException);
    const second = archive.indexOf(Buffer.from('PK\x01\x02'), pos + 1);
    archive.writeUInt32LE(0, second + 42);
    await expect(parseOfferProject(archive, [])).rejects.toThrow(BadRequestException);
  });

  it('отклоняет превышение общего размера до распаковки и повреждённый архив', async () => {
    const archive = await zip(entry());
    const part = { originalname: 'a.pdf', buffer: Buffer.alloc(8 * 1024 * 1024) };
    await expect(parseOfferProject(archive, Array(8).fill(part))).rejects.toThrow(/64 МБ/);
    await expect(parseOfferProject(archive.subarray(0, -5), [])).rejects.toThrow(BadRequestException);
  });
});
