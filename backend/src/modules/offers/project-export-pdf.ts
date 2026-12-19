import { drawClientProposal } from './project-client-pdf';
import { BadRequestException } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { fontDir } from '../../common/print/font-dir';
import { guardDoc } from '../../common/print/safe-doc';
import { printSafe } from '../../common/print/fill-text';
import { PAGE_H, PAGE_W, zoneOf, type Zones } from './offer-layout';
import {
  accentText, allPrices, companyText, description, projectCalculation, reviewText, sourceUrl, thumbnails, variants, type ProjectExport,
} from './project-export-data';

const navy = '#12344D', teal = '#036D70', ink = '#16364F', muted = '#486579', white = '#FFFFFF';
const mist = '#F0F5F8', amber = '#FFF0C2', rust = '#864512', lineColor = '#CDDEE6';
const left = 26, body = 543;
type ProjectZones = { [K in keyof Zones]: (NonNullable<Zones[K]> & { jpeg?: Buffer | null }) | null };
const money = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

function font(bold: boolean, serif = false) {
  if (serif) {
    const file = bold ? 'DejaVuSerif-Bold.ttf' : 'DejaVuSerif.ttf';
    const path = [join('/usr/share/fonts/truetype/dejavu', file), join('/usr/share/fonts/dejavu', file),
      join('C:/Windows/Fonts', bold ? 'timesbd.ttf' : 'times.ttf')].find(p => existsSync(p));
    if (path) return path;
  }
  const file = bold ? 'DejaVuSans-Bold.ttf' : 'DejaVuSans.ttf';
  return [join('/usr/share/fonts/truetype/dejavu', file), join('/usr/share/fonts/dejavu', file),
    join('C:/Windows/Fonts', bold ? 'arialbd.ttf' : 'arial.ttf')].find(p => existsSync(p)) || join(fontDir(), 'gost-a.ttf');
}

type Part = { value: string; size: number; color: string; bold: boolean; height: number; url?: string };

function render(doc: PDFKit.PDFDocument, project: ProjectExport, images: (Buffer | undefined)[], client: boolean, zones?: ProjectZones) {
  // PDFKit переиспользует один объект для всех страниц с тем же фоном.
  const backgrounds = [zones?.first, zones?.next].map(zone => zone?.jpeg && 'data:image/jpeg;base64,' + zone.jpeg.toString('base64'));
  const currency = client ? ' руб.' : '';
  const rect = (x: number, y: number, w: number, h: number, color: string) => doc.rect(x, y, w, h).fill(color);
  function face(size: number, bold: boolean) {
    return doc.font(bold ? 'bold' : 'regular').fontSize(size);
  }
  function text(value: string, x: number, y: number, w: number, size: number, color: string,
    bold = false, align: 'left' | 'center' | 'right' = 'left', url?: string) {
    const clean = printSafe(value);
    const measured = face(size, bold).widthOfString(clean);
    const width = Math.min(w, measured);
    if (measured > w) doc.fontSize(size * w / measured);
    const offset = align === 'right' ? w - width : align === 'center' ? (w - width) / 2 : 0;
    doc.fillColor(client ? '#000000' : color).text(clean, x + offset, y, { lineBreak: false });
    if (url) {
      doc.link(x + offset, y, width, size * 1.25, url);
      rect(x + offset, y + size * 1.1, width, 0.4, color);
    }
  }
  // Разбиваем по метрикам действующего шрифта, включая длинные коды без пробелов.
  function wrap(value: string, width: number, size: number, color: string, bold = false, url?: string) {
    const parts: Part[] = [];
    face(size, bold);
    const push = (s: string) => parts.push({ value: s, height: size * 1.35, color, size, bold, url });
    for (const paragraph of printSafe(value).split(/\r?\n/)) {
      let line = '';
      for (const token of paragraph.trim().split(/\s+/)) {
        if (line && doc.widthOfString(line + ' ' + token) > width) {
          push(line);
          line = '';
        }
        if (doc.widthOfString(token) <= width) line += (line ? ' ' : '') + token;
        else for (const char of token) {
          if (doc.widthOfString(line + char) > width) {
            push(line);
            line = '';
          }
          line += char;
        }
      }
      if (line) push(line);
    }
    return parts;
  }
  const height = (parts: Part[]) => parts.reduce((h, p) => h + p.height, 0);
  function paragraph(parts: Part[], x: number, y: number, width: number, color?: string) {
    for (const part of parts) {
      text(part.value, x, y, width, part.size, color ?? part.color, part.bold, 'left', part.url);
      y += part.height;
    }
    return y;
  }
  let page = 0;
  for (const company of variants(project)) {
    const { rows, priced, total } = projectCalculation(project, company);
    const t = client ? company.template : undefined;
    const accent = client ? '#E6E6E6' : navy;
    const contrast = accentText(accent);
    const size = t?.fontSize ?? 8;
    const photoWidth = t?.layout === 'compact' ? 54 : t?.layout === 'photo' ? 114 : 78;
    const photoHeight = photoWidth * 5 / 6;
    const infoWidth = 301 - photoWidth;
    const right = t?.photoSide === 'right';
    const photoX = right ? 368 - photoWidth : 60;
    const infoX = right ? 60 : 67 + photoWidth;
    const issued = client && !!company.number;
    const checking = !client || !allPrices(project);
    const tag = issued ? '№ ' + company.number : checking ? 'Для проверки' : '';
    const headerWidth = body - (tag ? 137 : 20);
    const title = wrap(project.title, body - 20, 11, ink, true);
    const customer = wrap(project.customer ? 'Заказчик  ·  ' + project.customer : client ? '' : 'Уточнить заказчика',
      body - 20, 9, project.customer ? muted : rust);
    const issuerName = client && !project.companies.length ? 'Спецификация' : company.name;
    const issuer = wrap(issuerName, headerWidth, 13, white, true);
    const companyInfo = client ? 'Цены и суммы указаны в рублях' : 'Наценка компании  ' + number.format(company.markupPct) + '%';
    const progress = 'Позиций с ценой — ' + priced + ' из ' + rows.length;
    let top = 0, bottom = 0;
    function start() {
      doc.addPage({ size: 'A4', margin: 0 });
      const zone = zones ? zoneOf(page, zones) : { top: 24, bottom: 827 };
      const bg = backgrounds[page === 0 ? 0 : 1];
      // На чистом продолжении оставляем снизу такое же поле, как сверху.
      // Бланк и явно заданная нижняя граница сохраняют свою зону подписи.
      if (page > 0 && zones && !bg && zones.next?.textBottom == null) {
        zone.bottom = PAGE_H - zoneOf(1).top;
      }
      if (bg) doc.image(bg, 0, 0, { width: PAGE_W, height: PAGE_H });
      page++;
      const footer = zone.bottom - 19;
      bottom = zones ? footer - 4 : 785;
      let y = zone.top;
      if (zones && (page > 1 || bottom - y < 250)) {
        const label = page > 1 ? project.title : ['Коммерческое предложение', project.title, project.customer].filter(Boolean).join('  ·  ');
        const short = wrap(label, headerWidth, 9.5, white, true);
        const h = height(short) + 10;
        rect(left, y, body, h, accent);
        paragraph(short, left + 10, y + 5, headerWidth, contrast);
        if (tag) {
          rect(454, y, 115, h, issued ? mist : amber);
          text(tag, 460, y + h / 2 - 6, 103, 10, issued ? ink : rust, true, 'center');
        }
        y += h;
      } else {
        const h = Math.max(34, 16 + height(issuer));
        rect(left, y, body, h, accent);
        paragraph(issuer, left + 10, y + 8, headerWidth, contrast);
        if (tag) {
          rect(454, y, 115, h, issued ? mist : amber);
          text(tag, 460, y + h / 2 - 6, 103, 10.5, issued ? ink : rust, true, 'center');
        }
        y += h;
        rect(left, y, body, 26, client ? white : teal);
        text('Коммерческое предложение', left + 10, y + 6, 350, 11, white, true);
        if (!client) text('Редакция ' + project.revision, 422, y + 7, 137, 9, white, false, 'right');
        y += 26;
        rect(left, y, body, 17 + height(title) + height(customer), mist);
        y = paragraph(title, left + 10, y + 7, body - 20);
        y = paragraph(customer, left + 10, y + 3, body - 20) + 7;
        text(checking ? progress : 'Позиций — ' + rows.length, left + 10, y + 6, 297, 8.5, teal, true);
        text(companyInfo, 334, y + 6, 225, 8.5, muted, false, 'right');
        y += 23;
      }
      rect(left, y, body, 23, accent);
      if (t) rect(left, y + 22, body, 1, t.accent);
      const headings: [string, number, number][] = [['№', 28, 29], ['Вид', photoX, photoWidth],
        ['Наименование и характеристики', infoX, infoWidth], ['Кол-во', 376, 44], [client ? 'Цена' : 'Цена, ₽', 424, 64], [client ? 'Сумма' : 'Сумма, ₽', 492, 73]];
      for (const [label, x, w] of headings) text(label, x, y + 7, w, 8, contrast, true, 'center');
      rect(left, footer, body, 0.6, lineColor);
      text([tag, issuerName.replace(/\s+/g, ' ')].filter(Boolean).join('   /   '), left, footer + 4, 436, 8, muted);
      text('Лист ' + page, 470, footer + 4, 99, 8.5, teal, true, 'right');
      top = y + 23;
      if (zone.top < 0 || zone.bottom > PAGE_H || top + 36 > bottom) {
        throw new BadRequestException('На бланке не хватает места для заголовка и таблицы. Проверьте границы текста');
      }
      return top;
    }
    let y = start();
    for (const [i, { line, price, amount }] of rows.entries()) {
      const url = client ? undefined : sourceUrl(line.priceUrl);
      const info = [
        ...wrap(line.name, infoWidth, size + 1.5, ink, true),
        ...wrap(description(line) || (!client && !line.description ? 'Уточнить характеристики' : ''), infoWidth, size, ink),
        ...wrap(line.article ? 'Арт. ' + line.article : client ? '' : 'Нужен артикул', infoWidth, size, line.article ? teal : rust, true),
      ];
      if (!client) info.push(
        ...wrap([line.basePrice != null ? 'База ' + money.format(line.basePrice) + ' ₽' : '',
          line.basePrice != null || line.markupPct ? 'Наценка ' + number.format(line.markupPct ?? 0) + '%' : '',
          line.priceSource || (url ? 'Источник цены' : '')].filter(Boolean).join('   ·   '), 223, 7.5, muted, false, url),
        ...wrap(reviewText(line), 223, 7.5, rust),
        ...wrap(line.sourceKey || '', 223, 7, muted),
      );
      const no = wrap(line.sourceNo, 28, 8, ink, true);
      const qty = wrap(line.unit, 41, 8, muted);
      let offset = 0;
      do {
        const first = offset === 0;
        const minimum = first ? Math.max(photoHeight + 17, height(no) + 16, height(qty) + 30) : 32;
        const needed = Math.max(minimum, height(info.slice(offset)) + 15);
        const reserve = i === rows.length - 1 ? 40 : 0;
        if (y > top && y + needed + reserve > bottom) y = start();
        if (y + minimum > bottom && page === 1 && zones) y = start();
        if (y + minimum > bottom) throw new BadRequestException('Строка не помещается на бланке. Проверьте границы текста');
        let used = 15;
        const begin = offset;
        while (offset < info.length && y + used + info[offset].height <= bottom) used += info[offset++].height;
        if (begin === offset) throw new BadRequestException('Слишком длинная шапка КП для печати');
        const h = Math.max(minimum, used);
        rect(left, y, body, h, i % 2 ? (client ? '#F7F7F7' : mist) : white);
        if (!client && (!line.article || !line.description || line.issues.length || !line.image || price == null)) rect(left, y, 2.5, h, '#D69727');
        paragraph(info.slice(begin, offset), infoX, y + 7, infoWidth);
        if (first) {
          paragraph(no, 31, y + (h - height(no)) / 2, 26);
          if (images[i]) doc.image(images[i]!, photoX, y + (h - photoHeight) / 2, { width: photoWidth, height: photoHeight });
          else if (!client) text('Нет фото', 61, y + h / 2 - 5, 76, 8, rust, false, 'center');
          const qy = y + (h - height(qty) - 13) / 2;
          text(number.format(line.quantity), 375, qy, 44, 9, ink, true, 'center');
          for (const [j, p] of qty.entries()) text(p.value, 375, qy + 13 + j * p.height, 44, 8, muted, false, 'center');
          if (price == null || amount == null) {
            rect(422, y + h / 2 - 11, 140, 21, amber);
            text(client ? 'Цена уточняется' : 'Уточнить цену', 423, y + h / 2 - 5.5, 138, 8, rust, true, 'center');
          } else {
            if (checking && line.estimated) {
              rect(421, y + h / 2 - 18, 143, 37, amber);
              text(client ? 'Ориентировочно' : 'Цена по аналогу', 423, y + h / 2 - 15, 138, 7.5, rust, true, 'center');
            }
            text(money.format(price) + currency, 421, y + h / 2 - 5, 64, 8.5, ink, false, 'right');
            text(money.format(amount) + currency, 489, y + h / 2 - 5, 73, 9, teal, true, 'right');
          }
        } else text('Продолжение', photoX, y + 7, photoWidth, 7.5, muted);
        y += h;
        rect(left, y - 0.6, body, 0.6, lineColor);
      } while (offset < info.length);
    }
    if (y + 36 > bottom) y = start();
    rect(left, y, body, 34, accent);
    text(checking ? 'Итого по указанным ценам' : 'Итого', left + 10, y + 10, 288, 10, contrast, true);
    text(total == null ? 'Нет цен' : money.format(total) + (client ? currency : ' ₽'), 334, y + 9, 225, 12, contrast, true, 'right');
    y += 42;
    for (const block of companyText(company)) {
      for (const p of wrap(block, body - 20, size, ink)) {
        if (y + p.height + 5 > bottom) y = start();
        rect(left, y, body, p.height + 5, mist);
        paragraph([p], left + 10, y + 2, body - 20);
        y += p.height + 5;
      }
      y += 5;
    }
    if (client) continue;
    for (const p of wrap(project.issues.join('\n'), body - 20, 8.5, rust)) {
      if (y + p.height + 5 > bottom) y = start();
      rect(left, y, body, p.height + 5, amber);
      paragraph([p], left + 10, y + 2, body - 20);
      y += p.height + 5;
    }
  }
}

export async function projectPdf(project: ProjectExport, client = false, zones?: ProjectZones): Promise<Buffer> {
  if (client && project.companies.length > 1) throw new BadRequestException('Выберите только одну фирму');
  const images = await thumbnails(project);
  const doc = guardDoc(new PDFDocument({ autoFirstPage: false, margin: 0 }), 'Проверка КП');
  const seller = project.companies[0];
  const letter = client && (seller?.pdfEdition === 2 || seller?.pdfEdition === 3) && seller.template?.layout === 'compact';
  doc.registerFont('regular', font(false, letter));
  doc.registerFont('bold', font(true, letter));
  return new Promise<Buffer>((resolve, reject) => {
    const buffers: Buffer[] = [];
    doc.on('data', chunk => buffers.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(buffers)));
    const firm = project.companies[0];
    if (client && (firm?.pdfEdition === 2 || firm?.pdfEdition === 3) && firm.template) drawClientProposal(doc, project, firm, firm.template, images, zones);
    else render(doc, project, images, client, client ? zones : undefined);
    doc.end();
  });
}
