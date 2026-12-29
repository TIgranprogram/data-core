// C377. Статический заказ-наряд MAX. Имя чата и имя файла не определяют фирму и номер договора.
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { MAX_BYTES } from './store.mjs';

const backend = createRequire(new URL('../../backend/package.json', import.meta.url));
const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim();

export class Review extends Error {}
function check(value, message = 'Повреждённая или неподдерживаемая книга Excel.') {
  if (!value) throw new Review(message);
}

// Сверяем границы и контрольные суммы до ExcelJS, который распаковывает всю книгу в память.
function inspectArchive(zip, SaxesParser) {
  check(zip.length >= 22 && zip.length <= MAX_BYTES);
  const end = zip.length - 22;
  check(zip.readUInt32LE(end) === 0x06054b50 && zip.readUInt16LE(end + 20) === 0 && !zip.readUInt32LE(end + 4));
  const count = zip.readUInt16LE(end + 10);
  const dir = zip.readUInt32LE(end + 16);
  check(count > 0 && count <= 512 && count === zip.readUInt16LE(end + 8) && dir + zip.readUInt32LE(end + 12) === end);
  const names = new Set();
  let total = 0, pos = dir, pictures = 0, merges = 0, sheets = 0, nodes = 0;
  const cells = new Set();
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && zip.readUInt32LE(pos) === 0x02014b50);
    const flags = zip.readUInt16LE(pos + 8), method = zip.readUInt16LE(pos + 10);
    const packed = zip.readUInt32LE(pos + 20), size = zip.readUInt32LE(pos + 24);
    const length = zip.readUInt16LE(pos + 28), start = zip.readUInt32LE(pos + 42);
    check(!(flags & ~0x080e) && (method === 0 || method === 8) && length > 0 && length <= 512);
    const name = zip.toString('utf8', pos + 46, pos + 46 + length);
    check(!names.has(name.toLowerCase()) && !/(?:^\/|\.\.|\\|:|\0)/u.test(name));
    names.add(name.toLowerCase());
    check(!/(?:vbaproject|activex\/|embeddings\/|externallinks\/|connections\.xml|querytables\/|macrosheets\/)/iu.test(name),
      'Сохраните статическую копию без макросов, вложенных объектов и внешних связей.');
    check(start + 30 <= dir && zip.readUInt32LE(start) === 0x04034b50 && zip.readUInt16LE(start + 6) === flags &&
      zip.readUInt16LE(start + 8) === method && zip.readUInt16LE(start + 26) === length &&
      zip.toString('utf8', start + 30, start + 30 + length) === name);
    const from = start + 30 + length + zip.readUInt16LE(start + 28);
    total += size;
    check(from + packed <= dir && total <= 40 * 1024 * 1024 && size <= 10 * 1024 * 1024, 'Превышен размер распакованной книги.');
    const raw = zip.subarray(from, from + packed);
    const data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : raw;
    check(data.length === size && zlib.crc32(data) === zip.readUInt32LE(pos + 16));
    pos += 46 + length + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
    if (!/\.(?:xml|rels)$/iu.test(name)) continue;
    const parser = new SaxesParser();
    const address = /^[A-Z]([1-9]\d{0,3})$/;
    let depth = 0, row = 0;
    parser.on('doctype', () => check(false));
    parser.on('closetag', () => depth--);
    parser.on('opentag', ({ name: tag, attributes: a }) => {
      check(++depth <= 80 && ++nodes <= 200000, 'Слишком сложная книга Excel.');
      const local = tag.split(':').pop();
      if (local === 'sheet') sheets++;
      if (local === 'blip') {
        check(a['r:embed'], 'У фото нет встроенного оригинала. Ссылки не загружаются.');
        check(++pictures <= 512, 'Слишком много фотографий в книге.');
      }
      if (local === 'Relationship' && a.TargetMode === 'External') {
        // Excel хранит ссылку на источник рядом с локальной копией. Используем только
        // r:embed и байты media из архива, без разрешения адресов и переходов по ссылкам.
        check(/\/hyperlink$/.test(a.Type) || (name.startsWith('xl/drawings/_rels/') && /\/image$/.test(a.Type)),
          'Книга содержит неподдерживаемые внешние связи.');
      }
      if (!name.startsWith('xl/worksheets/')) return;
      if (local === 'row') {
        check(/^[1-9]\d{0,3}$/.test(a.r) && +a.r > row);
        row = +a.r;
      }
      if (local === 'c') {
        check(address.test(a.r) && +a.r.slice(1) === row && !cells.has(a.r) && cells.size < 30000);
        cells.add(a.r);
      }
      if (local === 'col') check(+a.min >= 1 && +a.max <= 16384 && +a.min <= +a.max);
      if (local === 'f') check(false, 'В книге есть формулы. Нужна статическая копия со значениями.');
      if (local === 'mergeCell') {
        const [left, right] = a.ref.split(':');
        check(address.test(left) && address.test(right) && left.slice(1) === right.slice(1) && ++merges <= 1000,
          'Объединённые строки требуют ручной сверки.');
      }
    });
    parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
  }
  check(pos === end && names.has('xl/workbook.xml'));
  check(sheets === 1, 'Нужна книга с одним листом заказа.');
  return pictures;
}

function shipment(text) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})(?:\s*г\.?)?$/iu.exec(text);
  check(m, 'Проверьте дату отгрузки.');
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const date = new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[1])));
  check(date.getUTCFullYear() === year && date.getUTCMonth() + 1 === +m[2] && date.getUTCDate() === +m[1], 'Проверьте дату отгрузки.');
  return date.toISOString().slice(0, 10);
}

function header(rows) {
  const order = { lines: [] };
  const notes = [];
  for (const text of rows) {
    if (/^поставщик\s*:/iu.test(text)) {
      const key = clean(text.slice(text.indexOf(':') + 1)).toUpperCase().replace(/^ООО\s+/u, '').replace(/[\s«»"–—_-]/gu, '');
      check(!order.company && /^(СПОРТИНЮГ|СПОРТСТРОЙЮГ|СИЮ|ССЮ|СПОРТСЕТ)$/u.test(key), 'Проверьте нашу компанию в поле «Поставщик».');
      order.company = ({ СПОРТИНЮГ: 'СИЮ', СПОРТСТРОЙЮГ: 'ССЮ' })[key] ?? key;
    } else if (/^форма оплаты\s*:/iu.test(text)) {
      const value = clean(text.slice(text.indexOf(':') + 1));
      check(!order.paymentForm && value.length <= 50, 'Сверьте форму оплаты.');
      if (value) order.paymentForm = value;
    } else if (/^заказ(?=[\s№])/iu.test(text)) {
      const match = /^заказ\s*№?\s*(\d+(?:[-/]\d+)*(?:-[а-яё]|\s[а-яё]{2,})?)(?:\s*\(2026\))?$/iu.exec(text);
      check(!order.orderNo && match && match[1].length <= 50, 'Не удалось однозначно определить номер договора.');
      order.orderNo = match[1];
    } else if (/^заказчик(?=[\s:])/iu.test(text)) {
      check(!order.customer, 'В книге несколько заказчиков.');
      const [customer, ...rest] = text.replace(/^заказчик\s*:?\s*/iu, '').split(/(?=дата отгрузки\s*:|срок изготовления\s*:)/iu);
      order.customer = customer.replace(/[,;\s]+$/u, '');
      notes.push(...rest.map(clean));
    } else notes.push(text);
  }
  check(order.company && order.orderNo && order.customer && order.customer.length <= 300,
    'Для договора нужны номер, заказчик и наша компания из заказа.');
  for (const note of notes) {
    if (!/^дата отгрузки\s*:/iu.test(note)) continue;
    check(!order.shipDate, 'В книге несколько дат отгрузки.');
    order.shipDate = shipment(clean(note.slice(note.indexOf(':') + 1)));
  }
  if (notes.length) order.notes = notes.join('\n');
  return order;
}

function positions(sheet) {
  const rows = [];
  sheet.eachRow(row => {
    const values = [];
    row.eachCell(cell => {
      if (cell.isMerged && cell.master.address !== cell.address) return;
      check(['number', 'string'].includes(typeof cell.value) || cell.value?.richText ||
        (cell.value?.hyperlink && typeof cell.value.text === 'string'), 'Проверьте тип значения в строке ' + row.number);
      if (clean(cell.text)) values[cell.col - 1] = clean(cell.text);
    });
    if (values.length) rows.push({ row: row.number, values });
  });
  const head = rows.findIndex(({ values: [no, title] }) => no === '№' && /наименование/iu.test(title));
  check(head > 0, 'Нет таблицы позиций заказа.');
  const [, , quantity, unit] = rows[head].values;
  check(/^кол(?:-?во|ичество)$/iu.test(quantity) && /^ед/iu.test(unit), 'Проверьте столбцы количества и единиц.');
  const order = header(rows.slice(0, head).map(({ values }) => values.filter(Boolean).join(' ')));
  const byRow = new Map(), appendix = [];
  let last = 0;
  for (const { row, values } of rows.slice(head + 1)) {
    const [no, title, raw, unit, kind, color] = values;
    // У однотипных заказов под таблицей бывает блок характеристик в B:C.
    // Только после пустого разделителя, без № и единиц, до конца документа.
    if (last && row > last + 1 && !no && title && values.length <= 3 &&
        (appendix.length || /^!|:$/u.test(title)) && (byRow.size === 1 || /^!/u.test(title))) {
      appendix.push(values.filter(Boolean).join(' — '));
      continue;
    }
    check(!appendix.length, 'В таблице есть строка после блока примечаний. Проверьте разделение позиций.');
    check(!(no && values.length === 1), 'В строке ' + row + ' указан только номер. Сверьте пустую позицию.');
    const qty = Number(raw?.replace(',', '.'));
    check(/^\d+$/u.test(no) && Number(no) === order.lines.length + 1 && title && title.length <= 500 &&
      /^\d+(?:[.,]\d+)?$/u.test(raw) && qty > 0 && qty <= Number.MAX_SAFE_INTEGER && unit && unit.length <= 30,
      'Сверьте номер, название, количество и единицу в строке ' + row);
    const line = { title, qty, unit: unit === 'пар' ? 'пара' : unit, photos: [] };
    const notes = [];
    if (kind?.length > 100) notes.push('Вид — ' + kind);
    else if (kind) line.kind = kind;
    if (color?.length > 100) notes.push('Цвет — ' + color);
    else if (color) line.color = color;
    notes.push(...values.slice(6).filter(Boolean));
    if (notes.length) line.notes = notes.join('\n');
    order.lines.push(line);
    byRow.set(row, line);
    last = row;
  }
  check(order.lines.length, 'Нет позиций договора.');
  if (appendix.length) order.notes = [order.notes, ...appendix].filter(Boolean).join('\n');
  return { order, byRow };
}

// В некоторых заказах Excel упаковал фотографию в EMF. Поддерживаем только
// заголовок, один несжатый DIB 32 bpp и конец файла. Не исполняем команды EMF.
async function bitmapPng(file) {
  const reason = 'Проверьте фото EMF. Поддерживается только один встроенный растр.';
  check(file.length >= 248 && file.readUInt32LE(0) === 1 && file.readUInt32LE(4) === 108 &&
    file.readUInt32LE(40) === 0x464d4520 && file.readUInt32LE(48) === file.length &&
    file.readUInt32LE(52) === 3 && file.readUInt32LE(file.length - 20) === 14 &&
    file.readUInt32LE(file.length - 16) === 20, reason);
  const record = file.subarray(108, -20);
  const u32 = offset => record.readUInt32LE(offset);
  const width = u32(84), height = u32(88), size = width * height * 4;
  check(u32(0) === 81 && u32(4) === record.length && u32(24) === 0 && u32(28) === 0 &&
    u32(32) === 0 && u32(36) === 0 && u32(48) === 80 && u32(52) === 40 && u32(56) === 120 &&
    u32(60) === size && u32(64) === 0 && u32(68) === 0xcc0020 && u32(80) === 40 &&
    u32(92) === 0x200001 && u32(96) === 0 && u32(100) === size &&
    width > 0 && height > 0 && size === record.length - 120 && u32(44) === height &&
    u32(40) >= width && u32(40) <= width + 3 && u32(40) === u32(72) && u32(76) === height, reason);
  // Положительная высота DIB означает строки снизу вверх, четвёртый байт BGRX зарезервирован.
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    let dest = (height - y - 1) * width * 3;
    for (let x = 0; x < width; x++) {
      const offset = 120 + 4 * (y * width + x);
      rgb[dest++] = record[offset + 2];
      rgb[dest++] = record[offset + 1];
      rgb[dest++] = record[offset];
    }
  }
  return backend('sharp')(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

// Совместимо с backend/src/modules/photos/image-shrink.ts. Тяжёлый PNG даже после
// сжатия может быть больше 3 МБ. Уменьшаем копию, чтобы сервер не менял её повторно.
async function uploadBytes(bytes, type) {
  const image = backend('sharp')(bytes, { limitInputPixels: 40_000_000 });
  const meta = await image.metadata();
  check(meta.format === type, 'Проверьте формат фото.');
  const limit = 3 * 1024 * 1024;
  const side = Math.max(meta.width, meta.height);
  if (type === 'gif' || (bytes.length <= limit && side <= 2560)) {
    await image.resize(1, 1).raw().toBuffer();
    return bytes;
  }
  check((meta.pages ?? 1) === 1, 'Нужна сверка анимированного изображения.');
  let edge = Math.min(2560, side);
  for (let attempt = 0; attempt < 4; attempt++) {
    const copy = image.clone().rotate().resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true });
    if (type === 'png') copy.png({ compressionLevel: 9, effort: 8 });
    else if (type === 'webp') copy.webp({ quality: 85 });
    else copy.jpeg({ quality: 85, mozjpeg: true });
    const resized = await copy.toBuffer();
    if (resized.length <= limit) return resized;
    edge = Math.max(1, Math.floor(edge * 0.9 * Math.sqrt(limit / resized.length)));
  }
  throw new Review('Не удалось подготовить копию фото допустимого размера.');
}

async function photos(book, sheet, byRow, pictures) {
  const images = sheet.getImages();
  const used = new Map();
  check(images.length === pictures, 'Сверьте все фотографии в книге.');
  for (const { imageId, range } of images) {
    const row = range.tl.nativeRow + 1;
    let line = byRow.get(row);
    // В форме с единственной позицией следующие виды иногда стоят сразу под первым.
    if (!line && byRow.size === 1 && byRow.has(row - 1) && images.some(image => image.range.tl.nativeRow === row - 2)) {
      line = byRow.get(row - 1);
      if (!line.notes?.includes('фото под единственной позицией')) {
        line.notes = [line.notes, 'Дополнительное фото под единственной позицией. Сверьте привязку.'].filter(Boolean).join('\n');
      }
    }
    check(line, 'Фото в строке ' + row + ' вне позиции. Сверьте привязку к товару.');
    if (!used.has(imageId)) {
      const { buffer, extension } = book.getImage(imageId);
      const emf = extension.toLowerCase() === 'emf';
      const bytes = emf ? await bitmapPng(Buffer.from(buffer)) : Buffer.from(buffer);
      const signatures = { jpeg: 'ffd8ff', png: '89504e470d0a1a0a', gif: '47494638', webp: '52494646' };
      const magic = bytes.subarray(0, 8).toString('hex');
      const type = Object.keys(signatures).find(key => magic.startsWith(signatures[key]));
      check(type &&
        (type !== 'webp' || bytes.toString('ascii', 8, 12) === 'WEBP'), 'Неподдерживаемое или повреждённое фото.');
      try {
        used.set(imageId, { bytes: await uploadBytes(bytes, type), mime: 'image/' + type });
      } catch (error) {
        if (error instanceof Review) throw error;
        throw new Review('Не удалось проверить фото. Проверьте изображение и установку sharp.');
      }
    }
    line.photos.push(used.get(imageId));
  }
  check(book.media.length === used.size, 'Есть изображения без привязки к позиции.');
}

export async function parseOrderWorkbook(bytes) {
  try {
    check(typeof zlib.crc32 === 'function', 'Для проверки целостности XLSX обновите Node.js до версии 22 или выше.');
    const excel = createRequire(backend.resolve('exceljs'));
    const { Workbook } = backend('exceljs');
    const zip = Buffer.from(bytes);
    const pictures = inspectArchive(zip, excel('saxes').SaxesParser);
    const book = new Workbook();
    await book.xlsx.load(zip);
    const [sheet] = book.worksheets;
    check(book.worksheets.length === 1 && sheet.state === 'visible', 'Проверьте лист договора.');
    const { order, byRow } = positions(sheet);
    await photos(book, sheet, byRow, pictures);
    check((order.notes?.length ?? 0) <= 5000 && order.lines.every(line => (line.notes?.length ?? 0) <= 2000),
      'Примечание слишком длинное для карточки.');
    return order;
  } catch (error) {
    if (error instanceof Review) throw error;
    if (error.code === 'MODULE_NOT_FOUND') throw new Review('Установите зависимости backend для разбора книг Excel.');
    throw new Review('Не удалось прочитать книгу Excel. Проверьте файл и его формат.');
  }
}
