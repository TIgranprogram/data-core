import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { parseOrderWorkbook, Review } from './max-order-xlsx.mjs';

const backend = createRequire(new URL('../../backend/package.json', import.meta.url));
const { Workbook } = backend('exceljs');
const JSZip = createRequire(backend.resolve('exceljs'))('jszip');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

async function fixture(change = () => {}) {
  const book = new Workbook();
  const sheet = book.addWorksheet('Заказ-наряд');
  sheet.addRows([
    ['Поставщик:', 'Спортстройюг'],
    ['ЗАКАЗ №001 (2026)'],
    ['Форма оплаты: б/р'],
    ['ЗАКАЗЧИК: Учебная организация   ДАТА ОТГРУЗКИ: 20.01.2027'],
    [],
    ['№', 'НАИМЕНОВАНИЕ', 'Кол-во', 'Ед.изм.', 'Вид', 'Цвет'],
    [1, 'Качели', 2, 'шт', 'Сталь', 'Синий'],
    [2, 'Труба', '2,5', 'м'],
  ]);
  sheet.mergeCells('A4:I4');
  change(sheet, book);
  return book.xlsx.writeBuffer();
}

test('фирма и номер из тела, ведущие нули, фото по строкам и повтор одного изображения', async () => {
  const bytes = await fixture((sheet, book) => {
    const id = book.addImage({ buffer: png, extension: 'png' });
    sheet.addImage(id, 'H8:H8');
    sheet.addImage(id, 'H7:H7');
    sheet.addImage(id, { tl: { col: 8, row: 6 }, ext: { width: 10, height: 10 } });
  });
  const order = await parseOrderWorkbook(bytes);
  assert.equal(order.orderNo, '001');
  assert.equal(order.customer, 'Учебная организация');
  assert.equal(order.company, 'ССЮ');
  assert.equal(order.paymentForm, 'б/р');
  assert.equal(order.shipDate, '2027-01-20');
  assert.equal(order.lines.length, 2);
  const photo = { bytes: png, mime: 'image/png' };
  assert.deepEqual(order.lines[0], { title: 'Качели', qty: 2, unit: 'шт', kind: 'Сталь', color: 'Синий', photos: [photo, photo] });
  assert.deepEqual(order.lines[1], { title: 'Труба', qty: 2.5, unit: 'м', photos: [photo] });
  assert.deepEqual(await parseOrderWorkbook(bytes), order);
});

test('заказ без изображений остаётся без изображений', async () => {
  const order = await parseOrderWorkbook(await fixture());
  assert.deepEqual(order.lines.map(x => x.photos.length), [0, 0]);
});

test('крупные фото готовы к побайтовой сверке, GIF и исходный Excel не меняются', async () => {
  const sharp = backend('sharp');
  const wide = sharp({ create: { width: 3000, height: 100, channels: 3, background: 'blue' } });
  const gif = await wide.clone().gif().toBuffer();
  const jpeg = await wide.clone().jpeg().toBuffer();
  const raw = Buffer.alloc(1100 * 1100 * 3);
  // Несжимаемый шаблон пикселей детерминирован для проверки второго уменьшения.
  let x = 1;
  for (let i = 0; i < raw.length; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    raw[i] = x & 255;
  }
  const large = await sharp(raw, { raw: { width: 1100, height: 1100, channels: 3 } }).png().toBuffer();
  assert.ok(large.length > 3 * 1024 * 1024);
  const bytes = await fixture((sheet, book) => {
    sheet.addImage(book.addImage({ buffer: gif, extension: 'gif' }), 'H7:H7');
    sheet.addImage(book.addImage({ buffer: jpeg, extension: 'jpeg' }), 'H8:H8');
    sheet.addImage(book.addImage({ buffer: large, extension: 'png' }), 'I8:I8');
  });
  const original = Buffer.from(bytes);
  const { lines } = await parseOrderWorkbook(bytes);
  assert.deepEqual(lines[0].photos[0].bytes, gif);
  assert.equal((await sharp(lines[1].photos[0].bytes).metadata()).width, 2560);
  assert.ok(lines[1].photos[1].bytes.length <= 3 * 1024 * 1024);
  assert.deepEqual(bytes, original);
});

test('при ошибке одной строки невозможно получить неполный договор', async () => {
  for (const [ref, value, reason] of [
    ['A8', 3, /строке 8/], ['B8', null, /строке 8/], ['C8', '2шт', /строке 8/],
    ['B1', 'Неизвестная фирма', /компанию/], ['A2', 'ЗАКАЗ №123 (2025)', /номер/],
    ['C6', 'Ед.', /столбцы/], ['C7', { formula: '1+1', result: 2 }, /формулы/],
    ['A4', 'Заказчик: Учебный Дата отгрузки: 31.02.2026', /дату/],
  ]) {
    await assert.rejects(parseOrderWorkbook(await fixture(sheet => { sheet.getCell(ref).value = value; })), reason);
  }
});

test('фото без позиции, повреждённые фото и второй лист блокируют книгу', async () => {
  for (const [change, reason] of [
    [(sheet, book) => sheet.addImage(book.addImage({ buffer: png, extension: 'png' }), 'A1:A1'), /вне позиции/],
    [(sheet, book) => sheet.addImage(book.addImage({ buffer: png.subarray(0, 20), extension: 'jpeg' }), 'H7:H7'), /фото/],
    [(sheet, book) => book.addWorksheet('Продолжение'), /одним листом/],
  ]) await assert.rejects(parseOrderWorkbook(await fixture(change)), reason);
});

test('составные номера, третья фирма, подробный цвет и продолжение одного товара', async () => {
  for (const no of ['117-Б', '7 Учебный']) {
    const bytes = await fixture((sheet, book) => {
      sheet.getCell('A2').value = 'Заказ № ' + no;
      sheet.getCell('B1').value = 'Спортсет';
      sheet.getCell('F7').value = 'Красный '.repeat(16);
      sheet.getRow(8).values = [];
      sheet.getCell('B11').value = 'Характеристики:';
      sheet.getCell('B12').value = 'Размер';
      sheet.getCell('C12').value = '1 метр';
      const id = book.addImage({ buffer: png, extension: 'jpeg' });
      sheet.addImage(id, 'H7:H7');
      sheet.addImage(id, 'B8:B8');
    });
    const order = await parseOrderWorkbook(bytes);
    assert.equal(order.orderNo, no);
    assert.equal(order.company, 'СПОРТСЕТ');
    assert.equal(order.lines.length, 1);
    assert.match(order.notes, /Размер — 1 метр/);
    assert.match(order.lines[0].notes, /Цвет — Красный/);
    assert.match(order.lines[0].notes, /Сверьте привязку/);
    assert.deepEqual(order.lines[0].photos.map(p => p.mime), ['image/png', 'image/png']);
  }
});

test('без номера или с пустой строкой требуется сверка, текст отказа не раскрывает данные', async () => {
  for (const change of [
    sheet => { sheet.getCell('A2').value = 'Заказ № Секрет'; },
    sheet => { sheet.getRow(9).values = [3]; },
  ]) await assert.rejects(parseOrderWorkbook(await fixture(change)),
    e => e instanceof Review && !e.message.includes('Секрет'));
});

test('ссылка рядом с r:embed не подменяет встроенное фото, одна ссылка не подходит', async () => {
  const zip = await JSZip.loadAsync(await fixture((sheet, book) =>
    sheet.addImage(book.addImage({ buffer: png, extension: 'png' }), 'H7:H7')));
  const name = 'xl/drawings/drawing1.xml', rels = 'xl/drawings/_rels/drawing1.xml.rels';
  const source = await zip.file(name).async('string');
  zip.file(rels, (await zip.file(rels).async('string')).replace('</Relationships>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="https://example.invalid/blocked"/></Relationships>'));
  const read = async xml => {
    zip.file(name, xml);
    return parseOrderWorkbook(await zip.generateAsync({ type: 'nodebuffer' }));
  };
  const doc = await read(source.replace('r:embed="rId1"', 'r:link="rId2" r:embed="rId1"'));
  assert.deepEqual(doc.lines[0].photos[0].bytes, png);
  await assert.rejects(read(source.replace('r:embed="rId1"', 'r:link="rId2"')), /встроенного/);
});

test('поддержка только простого EMF с единственным DIB, проверка ориентации и цвета', async () => {
  const emf = Buffer.alloc(108 + 120 + 8 + 20);
  const write = (base, fields) => {
    for (const [offset, value] of Object.entries(fields)) emf.writeUInt32LE(value, base + Number(offset));
  };
  write(0, { 0: 1, 4: 108, 40: 0x464d4520, 48: emf.length, 52: 3 });
  write(108, { 0: 81, 4: 128, 40: 1, 44: 2, 48: 80, 52: 40, 56: 120, 60: 8, 68: 0xcc0020, 72: 1,
    76: 2, 80: 40, 84: 1, 88: 2, 92: 0x200001, 100: 8, 120: 0xff, 124: 0xff0000 });
  write(emf.length - 20, { 0: 14, 4: 20 });
  const read = async () => parseOrderWorkbook(await fixture((sheet, book) =>
    sheet.addImage(book.addImage({ buffer: emf, extension: 'emf' }), 'H7:H7')));
  const photo = (await read()).lines[0].photos[0];
  assert.equal(photo.mime, 'image/png');
  assert.deepEqual(await backend('sharp')(photo.bytes).raw().toBuffer(), Buffer.from([255, 0, 0, 0, 0, 255]));
  write(108, { 0: 80 });
  await assert.rejects(read(), /EMF/);
});

test('не читаем макросы, битый ZIP и книги с чрезмерной распаковкой', async () => {
  const zip = await JSZip.loadAsync(await fixture());
  const bytes = () => zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await assert.rejects(parseOrderWorkbook((await bytes()).subarray(0, -30)), /книга/);
  zip.file('xl/vbaProject.bin', Buffer.alloc(32));
  await assert.rejects(parseOrderWorkbook(await bytes()), /макросов/);
  zip.remove('xl/vbaProject.bin');
  zip.file('xl/media/image1.png', Buffer.alloc(11 * 1024 * 1024));
  await assert.rejects(parseOrderWorkbook(await bytes()), /размер/);
});
