import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { zipEntries, ZipEntry } from './project-import-zip';

export interface ImportedLine {
  sourceKey: string;
  sourceNo: string;
  name: string;
  description: string;
  unit: string;
  quantity: number;
  article: string;
  basePrice: number | null;
  markupPct: number;
  priceSource: string;
  priceUrl: string;
  review: string;
  image?: Buffer;
}

export interface ImportedProject {
  projectKey: string;
  revision: number;
  title: string;
  lines: ImportedLine[];
  documents: { name: string; buffer: Buffer }[];
}

const MB = 1024 * 1024;
const MAX_DOCUMENTS = 10;
const MAX_LINES = 200;
const imagePath = /^images\/[A-Za-z0-9_-]{1,120}\.(png|jpe?g)$/i;
const lineFields = [
  'sourceKey', 'sourceNo', 'name', 'description', 'unit', 'quantity', 'article',
  'basePrice', 'markupPct', 'priceSource', 'priceUrl', 'review', 'image',
];

function validate(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestException(message);
}

function fields(data: unknown, allowed: string[], label: string): asserts data is Record<string, unknown> {
  validate(data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).every(k => allowed.includes(k)),
    'Проверьте поля ' + label);
}

function text(value: unknown, label: string, max: number, required = false): string {
  const s = value ?? '';
  validate(typeof s === 'string' && s.length <= max && (!required || s.trim()) &&
    !/[\p{Cs}\p{Cc}]/u.test(s.replace(/[\n\r\t]/g, '')), 'Проверьте поле ' + label);
  return s.trim();
}

function decimal(value: unknown, label: string, min: number, max: number, places: number): number {
  validate(typeof value === 'number' && value >= min && value <= max &&
    Number(value.toFixed(places)) === value, 'Проверьте поле ' + label);
  return value;
}

function readLine(row: unknown, index: number, keys: Set<string>) {
  const prefix = 'строки ' + (index + 1) + ' — ';
  fields(row, lineFields, 'строки ' + (index + 1));
  const sourceKey = text(row.sourceKey, prefix + 'ключ', 128, true);
  validate(!keys.has(sourceKey), 'Повторяется ключ строки ' + (index + 1));
  keys.add(sourceKey);
  const priceUrl = text(row.priceUrl, prefix + 'ссылка на цену', 2048);
  if (priceUrl) {
    let url: URL | undefined;
    try { url = new URL(priceUrl); } catch { /* Сообщение с номером строки ниже. */ }
    validate(url && /^https?:\/\/[^/\\\s]/i.test(priceUrl) && !/[\s\\]/.test(priceUrl) && !url.username && !url.password,
      'Проверьте ссылку на цену в строке ' + (index + 1));
  }
  const image = text(row.image, prefix + 'изображение', 150);
  validate(!image || imagePath.test(image), 'Проверьте путь изображения в строке ' + (index + 1));
  const line: ImportedLine = {
    sourceKey, priceUrl,
    sourceNo: text(row.sourceNo, prefix + 'номер', 64, true),
    name: text(row.name, prefix + 'название', 300, true),
    description: text(row.description, prefix + 'характеристики', 1000),
    unit: text(row.unit, prefix + 'единица', 20, true),
    quantity: decimal(row.quantity, prefix + 'количество', 0.001, 1_000_000, 3),
    article: text(row.article, prefix + 'артикул', 100),
    basePrice: row.basePrice == null || row.basePrice === '' ? null :
      decimal(row.basePrice, prefix + 'цена', 0.01, 1_000_000_000, 2),
    markupPct: row.markupPct == null || row.markupPct === '' ? 0 :
      decimal(row.markupPct, prefix + 'наценка', -50, 200, 2),
    priceSource: text(row.priceSource, prefix + 'источник цены', 300),
    review: text(row.review, prefix + 'замечание', 1000),
  };
  return { line, image };
}

async function photo(path: string, entry: ZipEntry): Promise<Buffer> {
  validate(entry.size > 0 && entry.size <= 10 * MB, 'Изображение должно быть не больше 10 МБ');
  const bytes = await entry.read();
  const png = /\.png$/i.test(path);
  // До передачи в sharp отсекаем векторные форматы и ссылки на внешние ресурсы.
  validate(png ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) :
    bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255, 'Расширение изображения не соответствует содержимому');
  try {
    const input = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'warning' });
    const meta = await input.metadata();
    validate(meta.format === (png ? 'png' : 'jpeg') && (meta.pages ?? 1) === 1, 'Неверный формат изображения');
    return await input.rotate().flatten({ background: '#ffffff' })
      .resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  } catch {
    throw new BadRequestException('Повреждено изображение или превышен лимит 16 Мп — ' + path);
  }
}

// Multer передаёт байты UTF-8 в originalname как Latin-1. Уже декодированные имена сохраняем.
function uploadName(name: string): string {
  if ([...name].some(ch => ch.charCodeAt(0) > 255)) return name;
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(name, 'latin1'));
}

function addDocument(out: ImportedProject['documents'], original: string, buffer: Buffer) {
  const name = original.normalize('NFC');
  validate(out.length < MAX_DOCUMENTS, 'В комплекте допускается до 10 документов');
  validate(name.length <= 200 && name === name.trim() && !/^[. ]|[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(name) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name) && /\.(pdf|docx|xlsx)$/i.test(name),
    'Нужен документ с корректным именем и расширением PDF, DOCX или XLSX');
  validate(!out.some(item => item.name.toLowerCase() === name.toLowerCase()), 'Повторяется имя документа проекта');
  const message = 'Содержимое документа не соответствует расширению файла';
  if (/\.pdf$/i.test(name)) {
    validate(buffer.subarray(0, 5).toString('latin1') === '%PDF-' && buffer.subarray(-1024).includes('%%EOF'), message);
  } else {
    // Оригиналы не исполняем и не разбираем как ведомость, проверяем контейнер Office.
    const files = zipEntries(buffer, 4096, 256 * MB);
    const main = /\.docx$/i.test(name) ? 'word/document.xml' : 'xl/workbook.xml';
    validate(files.get('[Content_Types].xml')?.size && files.get(main)?.size &&
      ![...files.keys()].some(path => /\/vbaProject\.bin$/i.test(path)), message);
  }
  out.push({ name, buffer });
}

export async function parseOfferProject(archive: Buffer, documents: { originalname: string; buffer: Buffer }[]): Promise<ImportedProject> {
  try {
    validate(documents.length <= MAX_DOCUMENTS, 'В комплекте допускается до 10 документов');
    const extra = documents.reduce((sum, item) => sum + item.buffer.length, 0);
    validate(archive.length + extra <= 64 * MB, 'Общий размер комплекта превышает 64 МБ');
    const files = zipEntries(archive, MAX_LINES + MAX_DOCUMENTS + 3, 96 * MB - extra);
    const manifest = files.get('manifest.json');
    validate(manifest && manifest.size <= 2 * MB, 'Нужен manifest.json размером до 2 МБ');
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await manifest.read()));
    fields(data, ['schema', 'projectKey', 'revision', 'title', 'lines'], 'manifest.json');
    validate(data.schema === 'tiit.offer.v1', 'Поддерживается формат tiit.offer.v1');
    const projectKey = text(data.projectKey, 'ключ проекта', 128, true);
    const revision = decimal(data.revision, 'ревизия проекта', 1, Number.MAX_SAFE_INTEGER, 0);
    const title = text(data.title, 'название проекта', 300, true);
    validate(Array.isArray(data.lines) && data.lines.length && data.lines.length <= MAX_LINES, 'В проекте должно быть от 1 до 200 строк');
    const keys = new Set<string>();
    const rows = data.lines.map((row, i) => readLine(row, i, keys));
    const images = new Set(rows.map(row => row.image).filter(Boolean));
    const originals: ImportedProject['documents'] = [];
    for (const [path, entry] of files) {
      if (path === 'manifest.json' || path === 'images/' || path === 'documents/' || images.has(path)) continue;
      validate(path.startsWith('documents/'), 'В ZIP есть лишние файлы или непривязанные изображения');
      addDocument(originals, path.slice('documents/'.length), await entry.read());
    }
    for (const item of documents) addDocument(originals, uploadName(item.originalname), item.buffer);

    // Обрабатываем последовательно и только один раз для общего фото нескольких позиций.
    const photos = new Map<string, Buffer>();
    let bytes = 0;
    for (const [i, { line, image }] of rows.entries()) {
      if (!image) continue;
      const entry = files.get(image);
      validate(entry, 'Не найдено изображение строки ' + (i + 1));
      if (!photos.has(image)) photos.set(image, await photo(image, entry));
      line.image = photos.get(image)!;
      bytes += line.image.length;
      validate(bytes <= 32 * MB, 'Объём фотографий КП превышает 32 МБ');
    }
    return { projectKey, revision, title, lines: rows.map(row => row.line), documents: originals };
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('Проверьте ZIP, manifest.json и кодировку имён файлов проекта');
  }
}
