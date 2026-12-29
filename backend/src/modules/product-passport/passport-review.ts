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
  // В одной категории WRK есть и турники, и инвентарь для игр.
  const generalSport = p.passportCategory === 'WRK' && /гирями|теннис|текбол|панна[- ]футбол|бокс[её]р|баскетбольная стойка|мишень|скамья/iu.test(p.name ?? '');
  const explicitLife = (p as { explicitLife?: boolean }).explicitLife !== false;
  const sections = snapshot.sections.map(section => ({ ...section, items: section.items.map(item => {
    if (item.src !== 'all' && item.src !== 'type') return item;
    if ('edited' in item && item.edited) return item;
    const message = reviewParagraph(section.key, item.text, generalSport, explicitLife);
    return message === item.text ? item : { ...item, text: message };
  }) }));
  const text = printableText({ ...snapshot, sections }, { variant: 'full', category: p.passportCategory });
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
  const passport = { ...p, serviceLifeYears: explicitLife ? p.serviceLifeYears : undefined, passportNumber: '', productCode: '', warrantyCode: '', certificate: null,
    bom: supplied?.length ? supplied : [{ pos: 1, code: '', name: '', unit: '' }] };
  return {
    ...input, review: true, passport, text, images, watermark: undefined, missingImages: [],
    withStamp: false, seal: undefined, signature: undefined, mono: true, logo: await gray(input.logo),
    defectImages: await photos(input.defectImages), moduleImages: await photos(input.moduleImages),
    look: input.look ? { ...input.look, page: await gray(input.look.page), cover: await gray(input.look.cover) } : undefined,
  };
}

// Только известные типовые формулировки в образце. Свои тексты и заполненные акты не обрабатываем.
export function reviewParagraph(section: string, text: string, generalSport: boolean, explicitLife: boolean) {
  if (section === 'acceptance' && text === 'Изделие изготовлено и принято в соответствии с технической документацией изготовителя и признано годным для эксплуатации.')
    return 'Заключение о соответствии изделия технической документации и годности к эксплуатации ____________________________________________';
  if (!explicitLife && section === 'general' && /^Назначенный срок службы изделия, лет: [0-9]+\. Срок исчисляют со дня ввода изделия в эксплуатацию\.$/.test(text))
    return 'Назначенный срок службы изделия, лет __________';
  if (!generalSport) return text;
  if (section === 'general') return text.replace(/^Настоящий паспорт распространяется на спортивное оборудование для занятий с собственным весом: /,
    'Настоящий паспорт распространяется на изделие ');
  if (section === 'use') {
    if (text === 'Изделие предназначено для упражнений с собственным весом.') return 'Изделие используют только по назначению, указанному в разделе 1.';
    if (text === 'Перед занятием необходимо убедиться в исправности перекладин, брусьев и их креплений.') return 'Перед занятием необходимо убедиться в исправности изделия и его креплений.';
    if (text === 'Спрыгивают с элементов только на покрытие в пределах зоны безопасности.') return 'Зону безопасности оставляют свободной от посторонних предметов.';
  }
  if (section === 'checks') {
    if (text === 'Проверяют, что перекладины и поручни не проворачиваются в опорах.') return 'Осматривают опоры и соединения. Недопустимы ослабление крепежа и смещение неподвижных деталей.';
    if (text === 'Проверяют поверхность в местах хвата: на ней не должно быть сколов покрытия, коррозии и заусенцев.') return 'На поверхностях, с которыми соприкасается пользователь, не должно быть заусенцев, сколов покрытия и следов коррозии.';
  }
  return text;
}
