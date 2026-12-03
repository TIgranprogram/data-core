import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';
import { inflateSync } from 'zlib';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFPage, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';

type Role = 'seal' | 'sign';
export type AttachmentMarks = { seal?: Buffer; sign?: Buffer; hide: Role[] };
type Fingerprint = { width: number; height: number; rgb: string; alpha: string };
const key = PDFName.of;
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const unknown = () => new BadRequestException('В готовом PDF нельзя надёжно отделить выбранные печать и подпись. Нужен PDF с подходящим оформлением.');

// Исторические растры талона СИЮ. Пары RGB и маски сверены отдельно с пятью оригиналами 36-26.
const historical: Record<Role, Fingerprint> = {
  seal: { width: 787, height: 800, rgb: 'e813102503e8b1059b8fe9b497613849bc2293eac8fc63c39b376984f33a8dc2', alpha: '76fc2dd5b3654aa74c99a1c4295728d515f62da4f2251794ca76843aff3733e3' },
  sign: { width: 158, height: 89, rgb: '901f6294c1d9bbb46d0c9f6f5bdb08725b35e25ecd973aec05ef42b980afbf7e', alpha: 'c6a9f14ff5a37f91361d4c224152d4a8d199c806362423cc1db595d9185f3c71' },
};

async function fingerprint(png: Buffer): Promise<Fingerprint> {
  const img = sharp(png).toColourspace('srgb');
  const { data: rgb, info } = await img.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = await img.ensureAlpha().extractChannel('alpha').raw().toBuffer();
  return { width: info.width, height: info.height, rgb: digest(rgb), alpha: digest(alpha) };
}

/** PDFKit хранит потоки PNG с альфой раздельно, без предикторов. Лимит распаковки задаёт эталон. */
type Budget = { bytes: number; resources: number };
function pixels(stream: PDFRawStream, max: number, budget: Budget) {
  const limit = Math.min(max, budget.bytes);
  if (!limit) throw unknown();
  const filter = stream.dict.get(key('Filter'))?.toString();
  if (stream.dict.has(key('DecodeParms'))) throw unknown();
  if (filter && filter !== '/FlateDecode') throw unknown();
  const bytes = filter ? inflateSync(stream.contents, { maxOutputLength: limit }) : stream.contents;
  if (bytes.length > limit) throw unknown();
  budget.bytes -= bytes.length;
  return bytes;
}

function matches(image: PDFRawStream, f: Fingerprint, budget: Budget) {
  const num = (field: string) => Number(image.dict.get(key(field))?.toString());
  if (num('Width') !== f.width || num('Height') !== f.height || num('BitsPerComponent') !== 8 ||
      image.dict.get(key('ColorSpace'))?.toString() !== '/DeviceRGB' || !image.dict.has(key('SMask'))) return false;
  const mask = image.dict.lookup(key('SMask'));
  if (!(mask instanceof PDFRawStream) || mask.dict.get(key('ColorSpace'))?.toString() !== '/DeviceGray') return false;
  const area = f.width * f.height;
  return digest(pixels(image, area * 3, budget)) === f.rgb && digest(pixels(mask, area, budget)) === f.alpha;
}

function warrantyPlacement(page: PDFPage, name: string, role: Role, f: Fingerprint, budget: Budget) {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map(ref => page.doc.context.lookup(ref)) : [contents];
  const size = role === 'seal' ? [104, 104] : [80, 40];
  const scale = Math.min(size[0] / f.width, size[1] / f.height);
  const number = '(-?(?:\\d+\\.?\\d*|\\.\\d+))';
  // Прямое рисование PNG в warranty() и та же инструкция после оптимизации MuPDF.
  if (!/^\/(?:I|Im)\d+$/.test(name)) throw unknown();
  const call = new RegExp(name + '\\s+Do\\b', 'g');
  const matrix = new RegExp(number + '\\s+0\\s+0\\s+' + number + '\\s+' + number + '\\s+' + number +
    '\\s+cm(?:\\s+0 0 0 rg)?\\s*$');
  let count = 0;
  for (const stream of streams) {
    if (!(stream instanceof PDFRawStream)) throw unknown();
    const text = Buffer.from(pixels(stream, 4 * 1024 * 1024, budget)).toString('latin1');
    for (const match of text.matchAll(call)) {
      const m = text.slice(Math.max(0, match.index! - 120), match.index).match(matrix);
      if (!m || Math.abs(Number(m[1]) - scale * f.width) > 0.02 || Math.abs(-Number(m[2]) - scale * f.height) > 0.02) throw unknown();
      // Координаты внутри полосы A5; допускают настроенные поля фирменного бланка.
      const left = Number(m[3]) - (role === 'seal' ? 84 : 46);
      const top = Number(m[4]) + Number(m[2]) - (role === 'seal' ? 302 : 296);
      if (left < 0 || left > 110 || Math.abs(top) > 80) throw unknown();
      count++;
    }
  }
  if (count !== 1) throw unknown();
}

/** Только в загруженной копии. copyPages не переносит отсоединённые пиксели и маски. */
export async function suppressAttachedMarks(pdf: PDFDocument, marks: AttachmentMarks) {
  if (!marks.hide.length) return;
  if (pdf.catalog.has(key('AcroForm'))) throw unknown();
  const budget = { bytes: 32 * 1024 * 1024, resources: 4096 };
  const replacements: { resources: PDFDict; name: PDFName }[] = [];
  for (const role of marks.hide) {
    const source = marks[role];
    const expected = source ? [await fingerprint(source), historical[role]] : [historical[role]];
    let found = false;
    for (const page of pdf.getPages()) {
      if (page.node.Annots()?.size()) throw unknown();
      const resources = page.node.Resources()?.lookupMaybe(key('XObject'), PDFDict);
      if (!resources) continue;
      for (const [name, ref] of resources.entries()) {
        if (--budget.resources < 0) throw unknown();
        const image = pdf.context.lookup(ref);
        if (!(image instanceof PDFRawStream) || image.dict.get(key('Subtype'))?.toString() !== '/Image') throw unknown();
        const f = expected.find(candidate => matches(image, candidate, budget));
        if (!f) continue;
        if (found) throw unknown();
        warrantyPlacement(page, name.toString(), role, f, budget);
        replacements.push({ resources, name });
        found = true;
      }
    }
    if (!found) throw unknown();
  }
  // Меняем только после обхода всех страниц: повтор общего словаря или объекта должен быть виден.
  const blank = pdf.context.register(pdf.context.formXObject([]));
  for (const { resources, name } of replacements) resources.set(name, blank);
}
