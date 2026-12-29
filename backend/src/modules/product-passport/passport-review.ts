import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { printableText } from './passport-blanks';
import type { PdfV2Input, PdfV2Text } from './passport-pdf-v2-types';

async function gray(buf?: Buffer | null) {
  if (!buf) return undefined;
  return sharp(buf).flatten({ background: 'white' }).greyscale().toColourspace('b-w').png().toBuffer();
}

/** Только образец шаблона. Никаких записей, присвоения номеров, подписей или подмены статуса. */
export async function reviewInput(input: PdfV2Input): Promise<PdfV2Input> {
  const p = input.passport;
  if (p.status !== 'draft' || p.variant !== 'full' || p.presentationVersion !== 1 || !input.org)
    throw new BadRequestException('Для согласования нужен полный шаблон нашей фирмы');
  const snapshot = (p as { textSnapshot?: PdfV2Text }).textSnapshot;
  if (!snapshot) throw new BadRequestException('Отсутствует текст шаблона');
  const text = printableText(snapshot, { variant: 'full', category: p.passportCategory });
  const images: PdfV2Input['images'] = {};
  for (const [kind, list] of Object.entries(input.images)) {
    const rows = [];
    for (const image of list ?? []) rows.push({ ...image, buf: (await gray(image.buf))! });
    images[kind] = rows;
  }
  async function photos(source: Record<string, Buffer> = {}) {
    const result: Record<string, Buffer> = {};
    for (const [key, b] of Object.entries(source)) result[key] = (await gray(b))!;
    return result;
  }
  const supplied = p.bom?.filter(row => row.name !== 'Комплектность поставки требует проверки');
  const passport = { ...p, passportNumber: '', productCode: '', warrantyCode: '', certificate: null,
    bom: supplied?.length ? supplied : [{ pos: 1, code: '', name: '', unit: '' }] };
  return {
    ...input, review: true, passport, text, images, watermark: undefined, missingImages: [],
    withStamp: false, seal: undefined, signature: undefined, mono: true, logo: await gray(input.logo),
    defectImages: await photos(input.defectImages), moduleImages: await photos(input.moduleImages),
    look: input.look ? { ...input.look, page: await gray(input.look.page), cover: await gray(input.look.cover) } : undefined,
  };
}
