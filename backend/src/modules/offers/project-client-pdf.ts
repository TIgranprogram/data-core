import { BadRequestException } from '@nestjs/common';
import { printSafe } from '../../common/print/fill-text';
import { PAGE_H, PAGE_W, zoneOf, type Zones } from './offer-layout';
import { allPrices, description, projectCalculation, type ExportCompany, type ProjectExport } from './project-export-data';
import type { ProjectTemplate } from './project-template';

type Blanks = { [K in keyof Zones]: (NonNullable<Zones[K]> & { jpeg?: Buffer | null }) | null };
type Line = { value: string; size: number; bold: boolean; h: number };
const currency = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rub = (value: number) => currency.format(value) + ' руб.';
const unit = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
const height = (lines: Line[]) => lines.reduce((sum, line) => sum + line.h, 0);
const X = 32, W = 531, R = X + W;
const invalid = () => new BadRequestException('На бланке не хватает места для КП. Проверьте поля и длину заголовка.');

// Одна модель цен и исходных текстов. Различаются композиция, порядок полей и типографика.
export function drawClientProposal(doc: PDFKit.PDFDocument, project: ProjectExport, firm: ExportCompany,
  t: ProjectTemplate, images: (Buffer | undefined)[], zones?: Blanks) {
  const { rows, total, priced } = projectCalculation(project, firm);
  const checking = !allPrices(project);
  const catalog = t.layout === 'photo', ledger = t.layout === 'compact';
  const color = t.accent;
  const tint = (fraction: number) => '#' + [1, 3, 5].map(i =>
    Math.round(255 + (parseInt(color.slice(i, i + 2), 16) - 255) * fraction).toString(16).padStart(2, '0')).join('');
  const pale = tint(0.09), rule = tint(0.33);
  const backgrounds = [zones?.first, zones?.next].map(b => b?.jpeg && 'data:image/jpeg;base64,' + b.jpeg.toString('base64'));
  const box = (x: number, y: number, w: number, h: number, fill = color) => doc.rect(x, y, w, h).fill(fill);
  const face = (size: number, bold: boolean) => doc.font(bold ? 'bold' : 'regular').fontSize(size);
  function put(value: string, x: number, y: number, w: number, size: number, bold = false, right = false) {
    const s = printSafe(value);
    const width = face(size, bold).widthOfString(s);
    if (width > w) doc.fontSize(size * w / width);
    doc.fillColor('#000000').text(s, x + (right ? Math.max(0, w - width) : 0), y, { lineBreak: false });
  }
  function wrap(value: string, w: number, size: number, bold = false): Line[] {
    const lines: Line[] = [];
    const push = (s: string) => lines.push({ value: s, size, bold, h: size * 1.33 });
    face(size, bold);
    for (const paragraph of printSafe(value).split(/\r?\n/)) {
      let line = '';
      for (const word of paragraph.trim().split(/\s+/)) {
        const next = line ? line + ' ' + word : word;
        if (doc.widthOfString(next) <= w) { line = next; continue; }
        if (line) push(line);
        line = '';
        for (const ch of word) {
          if (line && doc.widthOfString(line + ch) > w) { push(line); line = ''; }
          line += ch;
        }
      }
      if (line) push(line);
    }
    return lines;
  }
  function draw(lines: Line[], x: number, y: number, w: number) {
    for (const l of lines) { put(l.value, x, y, w, l.size, l.bold); y += l.h; }
    return y;
  }
  const tag = [firm.number ? '№ ' + firm.number : '', checking ? 'Для проверки' : ''].filter(Boolean).join('   ·   ');
  const title = 'Коммерческое предложение';
  const sum = total == null ? 'Нет цен' : rub(total);
  const caption = checking ? 'Итого по указанным ценам' : 'Итого';
  const label = checking ? 'Позиций с ценой — ' + priced + ' из ' + rows.length : 'Позиций — ' + rows.length;
  const hasImages = images.some(Boolean);
  const photoW = !hasImages ? 0 : catalog ? 126 : ledger ? 46 : 68;
  const gap = photoW ? photoW + 10 : 0;
  const startX = X + (catalog ? 12 : ledger ? 36 : 32);
  const endX = catalog ? R - 12 : ledger ? 328 : 321;
  const infoX = startX + (t.photoSide === 'left' ? gap : 0);
  const photoX = t.photoSide === 'left' ? startX : endX - photoW;
  const width = endX - startX - gap;
  let page = 0, bottom = 0, top = 0;
  function sheet(withColumns = true) {
    const zone = zones ? zoneOf(page, zones) : { top: 28, bottom: PAGE_H - 28 };
    const bg = backgrounds[page ? 1 : 0];
    if (page && zones && !bg && zones.next?.textBottom == null) zone.bottom = PAGE_H - zoneOf(1).top;
    bottom = zone.bottom - 23;
    let y = zone.top;
    if (y < 0 || zone.bottom > PAGE_H || bottom - y < 72) throw invalid();
    doc.addPage({ size: 'A4', margin: 0 });
    if (bg) doc.image(bg, 0, 0, { width: PAGE_W, height: PAGE_H });
    page++;
    const short = page > 1 || bottom - y < 245;
    const headline = catalog ? project.title : ledger ? firm.name : title;
    const sub = catalog ? firm.name : ledger ? title : firm.name;
    const heading = short ? [firm.name, project.title, page === 1 ? title : ''].filter(Boolean).join('   /   ') : headline;
    const leftWidth = tag ? W - 158 : W - 24;
    const main = wrap(heading, leftWidth, short ? 9 : ledger ? 14 : catalog ? 19 : 17, true);
    const meta = wrap(tag, 136, 9, true);
    const band = Math.max(height(main), height(meta)) + 15;
    const details = [
      ...(!short ? wrap(sub, W - 24, 10, true) : []),
      ...(!short && !catalog ? wrap(project.title, W - 24, ledger ? 10 : 12, !ledger) : []),
      ...(page === 1 && project.customer ? wrap((catalog ? 'Для ' : 'Заказчик  ·  ') + project.customer, W - 24, 9) : []),
    ];
    const extra = ledger && page === 1 ? 43 : !short ? 21 : 0;
    const headH = band + height(details) + 7 + extra;
    const columns = withColumns && !catalog ? 23 : 0;
    if (y + headH + columns + 24 > bottom) throw invalid();
    if (ledger) {
      box(X, y, W, 2);
      box(X, y + band, W, 0.6, rule);
    } else if (catalog) {
      box(X, y, W, headH, pale);
      box(X, y, 5, headH);
    } else {
      box(X, y, W, 3);
      if (tag) box(R - 148, y + 3, 148, band - 3, pale);
    }
    draw(main, X + 10, y + 8, leftWidth);
    draw(meta, R - 141, y + 8, 136);
    draw(details, X + 10, y + band + 3, W - 24);
    y += headH;
    if (ledger && page === 1) {
      box(X, y - 41, W, 38, pale);
      box(X, y - 41, 5, 38);
      put('СМЕТА ПО ПОЗИЦИЯМ', X + 12, y - 35, 205, 9, true);
      put(label, X + 12, y - 21, 205, 8);
      put(caption, R - 278, y - 36, 264, 8, false, true);
      put(sum, R - 278, y - 25, 264, 15, true, true);
    } else if (!short) {
      put(catalog ? title : 'СПЕЦИФИКАЦИЯ', X + 10, y - 16, 300, 8, true);
      put(label, R - 194, y - 16, 184, 8, true, true);
    }
    if (columns) {
      box(X, y, W, columns, ledger ? tint(0.17) : pale);
      put('№', X + 5, y + 6, 25, 8, true);
      put(ledger ? 'Артикул и позиция' : 'Наименование и характеристики', startX, y + 6, endX - startX, 8, true);
      put('Кол-во', 334, y + 6, 44, 8, true, true);
      put('Цена', 383, y + 6, 78, 8, true, true);
      put('Сумма', 470, y + 6, 87, 8, true, true);
    }
    box(X, bottom + 5, W, 0.6, rule);
    put(firm.name, X, bottom + 9, W - 100, 8);
    put('Лист ' + page, R - 88, bottom + 9, 88, 8, true, true);
    top = y + columns;
    return top;
  }
  let y = sheet();
  for (const [i, { line, price, amount }] of rows.entries()) {
    const article = line.article ? wrap((ledger ? 'Код ' : 'Арт. ') + line.article, width, 8, ledger) : [];
    const name = wrap(line.name, width, t.fontSize + (catalog ? 2 : 0), true);
    const spec = wrap(description(line), width, t.fontSize);
    const info = ledger ? [...article, ...name, ...spec] : catalog ? [...name, ...article, ...spec] : [...name, ...spec, ...article];
    const no = wrap(line.sourceNo, catalog ? width : 24, 8, true);
    const qty = wrap([unit.format(line.quantity), line.unit].filter(Boolean).join(' '), catalog ? 95 : 45, 8.5, true);
    const estimated = checking && line.estimated && price != null;
    const inset = ledger ? 6 : 10;
    const imageH = images[i] ? photoW * 5 / 6 : 0;
    const priceH = Math.max(height(qty), estimated ? 28 : 15);
    let offset = 0;
    do {
      const first = offset === 0;
      const above = first && catalog ? height(no) + 3 : 0;
      const below = first && catalog ? priceH + 10 : 0;
      const overhead = inset * 2 + above + below;
      const min = first ? Math.max(imageH + inset * 2, catalog ? 0 : Math.max(height(no), priceH) + inset * 2) : 0;
      const need = Math.max(min, overhead + height(info.slice(offset)));
      if (y > top && y + need + (!ledger && i === rows.length - 1 ? 41 : 0) > bottom) y = sheet();
      if (page === 1 && y + Math.max(min, overhead + (info[offset]?.h ?? 0)) > bottom) y = sheet();
      if (y + min > bottom) throw invalid();
      const begin = offset;
      let used = overhead;
      while (offset < info.length && y + used + info[offset].h <= bottom) used += info[offset++].h;
      if (begin === offset) throw invalid();
      const h = Math.max(used, min);
      if (catalog) {
        box(X, y + 3, W, h - 6, '#FAFAFA');
        box(t.photoSide === 'left' ? R - 3 : X, y + 3, 3, h - 6);
      } else if (ledger) {
        if (i % 2) box(X, y, W, h, pale);
        for (const x of [X + 30, 331, 382, 466]) box(x, y, 0.5, h, rule);
      } else box(X, y, 26, h, pale);
      draw(info.slice(begin, offset), infoX, y + inset + above, width);
      if (first) {
        draw(no, catalog ? infoX : X + 4, y + inset, catalog ? width : 24);
        if (images[i]) doc.image(images[i]!, photoX, y + (h - imageH) / 2, { width: photoW, height: imageH });
        const at = catalog ? y + h - inset - priceH : y + (h - priceH) / 2;
        if (catalog) box(infoX, at - 5, width, 0.7, rule);
        draw(qty, catalog ? infoX : 335, at, catalog ? 95 : 45);
        const edge = catalog ? infoX + width : R - 6;
        if (price == null || amount == null) {
          put('Цена уточняется', edge - 161, at, 161, 9, true, true);
        } else {
          if (estimated) put('Ориентировочно', edge - 161, at, 161, 8, true, true);
          const baseline = at + (estimated ? 12 : 0);
          put((catalog ? 'Цена  ' : '') + rub(price), catalog ? edge - 240 : 385, baseline, catalog ? 114 : 76, 8.5, false, true);
          put(rub(amount), edge - (catalog ? 118 : 87), baseline, catalog ? 118 : 87, catalog ? 11 : 9, true, true);
        }
      }
      y += h;
      if (!catalog) box(X, y - 0.5, W, 0.5, rule);
    } while (offset < info.length);
  }
  if (!ledger && y + 40 > bottom) y = sheet(false);
  if (ledger) {
    box(X, y - 1, W, 1);
  } else if (catalog) {
    box(X, y + 4, W, 32, pale);
    put(sum, X + 12, y + 10, 260, 15, true);
    put(caption, X + 280, y + 13, W - 292, 10, true, true);
  } else {
    box(X, y + 1, W, 2);
    box(330, y + 3, R - 330, 32, pale);
    put(caption, X + 5, y + 11, 280, 11, true);
    put(sum, 335, y + 10, R - 342, 13, true, true);
  }
  y += ledger ? 10 : 40;
  const labels = catalog ? ['Порядок оплаты', 'Условия поставки', 'Гарантия', 'Реквизиты']
    : ledger ? ['Оплата', 'Поставка', 'Гарантия', 'Реквизиты'] : ['Условия оплаты', 'Поставка', 'Гарантия', 'Реквизиты'];
  for (const [idx, value] of [t.payment, t.delivery, t.warranty, t.details].entries()) {
    if (!value.trim()) continue;
    const lines = wrap(value, ledger ? W - 116 : W - 24, t.fontSize);
    let first = true;
    for (const line of lines) {
      const above = first ? (ledger ? 6 : 18) : 0;
      if (y + above + line.h + 3 > bottom) y = sheet(false);
      if (y + above + line.h + 3 > bottom) throw invalid();
      if (first) {
        if (!catalog) box(X, y, W, 0.5, rule);
        put(labels[idx], X + 8, y + 5, 103, 8, true);
      }
      if (catalog) box(X, y, 2, line.h + above, color);
      y = draw([line], X + (ledger ? 110 : 8), y + above, ledger ? W - 116 : W - 24);
      first = false;
    }
    y += 7;
  }
}
