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
  const letter = t.layout === 'compact', catalog = t.layout === 'photo';
  const grid = !letter && !catalog;
  const backgrounds = [zones?.first, zones?.next].map(b => b?.jpeg && 'data:image/jpeg;base64,' + b.jpeg.toString('base64'));
  const face = (size: number, bold: boolean) => doc.font(bold ? 'bold' : 'regular').fontSize(size);
  const ink = t.accent.replace(/[a-f\d]{2}/gi, pair => Math.min(parseInt(pair, 16), 105).toString(16).padStart(2, '0'));
  function put(value: string, x: number, y: number, w: number, size: number, bold = false, align: 'left' | 'center' | 'right' = 'left', color = '#000000') {
    const s = printSafe(value);
    const width = face(size, bold).widthOfString(s);
    if (width > w) doc.fontSize(size * w / width);
    const extra = Math.max(0, w - width);
    doc.fillColor(color).text(s, x + (align === 'right' ? extra : align === 'center' ? extra / 2 : 0), y, { lineBreak: false });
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
  function draw(lines: Line[], x: number, y: number, w: number, align: 'left' | 'center' | 'right' = 'left', color?: string) {
    for (const l of lines) { put(l.value, x, y, w, l.size, l.bold, align, color); y += l.h; }
    return y;
  }
  const number = firm.number && (firm.number.includes('№') ? firm.number : '№ ' + firm.number);
  const tag = [number && letter ? 'Исх. ' + number : number, checking ? 'Для проверки' : ''].filter(Boolean).join('   ');
  const title = 'Коммерческое предложение';
  const sum = total == null ? 'Нет цен' : rub(total);
  const caption = checking ? 'Итого по указанным ценам' : 'Итого';
  const label = checking ? 'Позиций с ценой — ' + priced + ' из ' + rows.length : 'Позиций — ' + rows.length;
  const photoW = !images.some(Boolean) ? 0 : catalog ? 164 : letter ? 59 : 51;
  const gap = photoW ? photoW + (grid ? 8 : 20) : 0;
  const startX = grid ? X + 28 : letter ? X + 52 : X;
  const endX = grid ? 326 : letter ? R - 25 : R;
  const infoX = startX + (t.photoSide === 'left' ? gap : 0);
  const photoX = t.photoSide === 'left' ? startX : endX - photoW;
  const width = endX - startX - gap;
  // Отдельная колонка подходит только для коротких строк. Для длинного текста
  // оставляем всю ширину и штатный постраничный перенос, не уменьшая шрифт.
  const nameW = Math.round(width * 0.46);
  const specW = width - nameW - 8;
  const split = grid && width >= 19 * t.fontSize && rows.some(({ line }) => description(line)) &&
    rows.every(({ line }) => wrap(description(line), specW, t.fontSize).length <= 6 &&
      wrap(line.name, nameW, t.fontSize, true).length <= 4 && wrap('Арт. ' + line.article, nameW, 9).length <= 2);
  const divider = infoX + nameW + 4;
  const edges = [X, X + 24, ...(split ? [divider] : []), 330, 385, 470, R];
  function cells(y: number, h: number, merged = false) {
    doc.lineWidth(0.45).strokeColor('#222222').rect(X, y, W, h);
    for (const at of merged ? [470] : edges.slice(1, -1)) doc.moveTo(at, y).lineTo(at, y + h);
    doc.stroke();
  }
  let page = 0, bottom = 0, top = 0;
  function sheet(withColumns = true) {
    const zone = zones ? zoneOf(page, zones) : { top: letter ? 54 : 32, bottom: PAGE_H - 28 };
    const bg = backgrounds[page ? 1 : 0];
    if (page && zones && !bg && zones.next?.textBottom == null) zone.bottom = PAGE_H - zoneOf(1).top;
    bottom = zone.bottom - 20;
    let y = zone.top;
    if (y < 0 || zone.bottom > PAGE_H || bottom - y < 72) throw invalid();
    doc.addPage({ size: 'A4', margin: 0 });
    if (bg) doc.image(bg, 0, 0, { width: PAGE_W, height: PAGE_H });
    page++;
    const short = page > 1 || bottom - y < 245;
    if (short) {
      y = draw(wrap([firm.name, project.title, tag, page === 1 ? title : '', page === 1 ? project.customer : ''].filter(Boolean).join('   /   '), W, 9), X, y, W) + 8;
    } else if (grid) {
      y = draw(wrap([title, tag].filter(Boolean).join(' '), W, 13, true), X, y, W, 'center') + 12;
      for (const [k,v] of [['От кого', firm.name], ['Заказчик', project.customer], ['Объект', project.title]]) {
        if (!v) continue;
        put(k + ':', X, y, 77, 10);
        y = draw(wrap(v, W - 82, 10), X + 82, y, W - 82) + 3;
      }
      y += 6;
    } else if (letter) {
      const sender = draw(wrap(firm.name, 232, 12, true), X + 26, y, 232, 'left', ink);
      const addr = draw(wrap(project.customer || '', 201, 12), R - 227, y, 201);
      y = Math.max(addr, draw(wrap(tag, 232, 11), X + 26, sender + 4, 232)) + 24;
      put(title, X, y, W, 15, true, 'center');
      const subject = firm.pdfEdition === 2 ? 'по проекту' : 'для объекта';
      y = draw(wrap('Предлагаем поставить следующие изделия ' + subject + ' «' + project.title.replaceAll('«', '„').replaceAll('»', '“') + '».', W - 52, 12), X + 26, y + 34, W - 52) + 6;
    } else {
      const head = draw(wrap(project.title, 323, 20, true), X, y, 323, 'left', ink);
      const sender = draw(wrap(firm.name, 185, 11, true), R - 185, y, 185, 'right');
      const ref = draw([...wrap(title, 185, 9), ...wrap(tag, 185, 11, true)], R - 185, sender + 3, 185, 'right');
      y = Math.max(ref, project.customer ? draw(wrap('Для ' + project.customer, 323, 10), X, head + 5, 323) : head) + 20;
    }
    if (letter && page === 1) {
      put(caption, X + 26, y, checking ? 158 : 34, 12);
      put(sum, X + 26 + (checking ? 163 : 36), y, 280, 12, true);
      y += 25;
    }
    if (page === 1 && checking) { put(label, X + (letter ? 26 : 0), y, W - 26, 9); y += 15; }
    if (grid && withColumns) {
      cells(y, 22);
      ['№', ...(split ? ['Наименование и артикул', 'Описание'] : ['Наименование и характеристики']), 'Кол-во', 'Цена', 'Сумма'].forEach((s, j) =>
        put(s, edges[j] + 2, y + 6, edges[j + 1] - edges[j] - 4, 9, false, 'center'));
      y += 22;
    }
    if (y + 22 > bottom) throw invalid();
    put(String(page), X, bottom + 7, W, 9, false, letter ? 'center' : 'right');
    top = y;
    return top;
  }
  let y = sheet();
  for (const [i, { line, price, amount }] of rows.entries()) {
    const textW = split ? nameW : width;
    const article = line.article ? wrap((letter ? 'Код ' : 'Арт. ') + line.article, textW, letter ? 10 : 9) : [];
    const size = t.fontSize + (letter ? 2 : 0);
    const name = wrap(catalog && line.sourceNo ? line.sourceNo + '. ' + line.name : line.name, textW, catalog ? size + 3 : size, !letter);
    const spec = wrap(description(line), split ? specW : width, size);
    const info = letter ? [...name, ...spec, ...article] : [...name, ...article, ...(split ? [] : spec)];
    const no = catalog ? [] : wrap(letter ? line.sourceNo + '.' : line.sourceNo, 20, grid ? 9 : 11);
    const qty = wrap([unit.format(line.quantity), line.unit].filter(Boolean).join(' '), grid ? 49 : width, grid ? 9 : size);
    const estimated = checking && line.estimated && price != null;
    const inset = grid ? 4 : letter ? 8 : 12;
    const imageH = images[i] ? photoW * 5 / 6 : 0;
    const priceH = Math.max(height(qty), estimated ? 28 : 15);
    if (!grid) {
      const count = qty.map(l => l.value).join(' ');
      const money = price == null || amount == null ? ['Цена уточняется'] :
        [...(estimated ? ['Ориентировочно'] : []), ...(letter ? [count + ' по ' + rub(price) + ' на сумму ' + rub(amount)] : ['Цена  ' + rub(price), 'Стоимость  ' + rub(amount)])];
      if (catalog || price == null || amount == null) info.push(...wrap('Количество  ' + count, width, size));
      for (const value of money) info.push(...wrap(value, width, size, catalog && value === money.at(-1)));
    }
    let offset = 0;
    do {
      const first = offset === 0;
      const overhead = inset * 2;
      const min = first ? Math.max(imageH + inset * 2, split ? Math.max(height(spec), height(info)) + overhead : 0,
        catalog ? 0 : Math.max(height(no), grid ? priceH : 0) + inset * 2) : 0;
      const need = Math.max(min, overhead + height(info.slice(offset)));
      if (y > top && y + need + (!letter && i === rows.length - 1 ? 36 : 0) > bottom) y = sheet();
      if (page === 1 && y + Math.max(min, overhead + (info[offset]?.h ?? 0)) > bottom) y = sheet();
      if (y + min > bottom) throw invalid();
      const begin = offset;
      let used = overhead;
      while (offset < info.length && y + used + info[offset].h <= bottom) used += info[offset++].h;
      if (begin === offset) throw invalid();
      const h = Math.max(used, min);
      if (grid) cells(y, h);
      const visible = info.slice(begin, offset);
      draw(visible, infoX, y + (grid ? (h - height(visible)) / 2 : inset), textW);
      if (split) draw(spec, divider + 4, y + (h - height(spec)) / 2, specW);
      if (first) {
        if (!catalog) draw(no, letter ? X + 26 : X + 2, y + (grid ? (h - height(no)) / 2 : inset), 20, grid ? 'center' : 'left');
        if (images[i]) doc.image(images[i]!, photoX, y + (h - imageH) / 2, { width: photoW, height: imageH });
        if (grid) {
          const at = y + (h - priceH) / 2;
          draw(qty, 333, y + (h - height(qty)) / 2, 49, 'center');
          if (price == null || amount == null) put('Цена уточняется', 388, at, 79, 9, false, 'center');
          else {
            if (estimated) put('Ориентировочно', 388, at, 79, 8, false, 'center');
            const baseline = at + (estimated ? 12 : 0);
            put(rub(price), 388, baseline, 79, 9, false, 'right');
            put(rub(amount), 473, baseline, 86, 9, false, 'right');
          }
        }
      }
      y += h;
    } while (offset < info.length);
  }
  if (!letter) {
    if (y + 35 > bottom) y = sheet(false);
    if (grid) {
      cells(y, 22, true);
      put(caption, X + 5, y + 6, 428, 10, true, 'right');
      put(sum, 473, y + 6, 86, 10, true, 'right');
      y += 34;
    } else {
      put(caption, X, y + 4, checking ? 192 : 50, 12);
      put(sum, X + (checking ? 196 : 53), y + 2, 300, 15, true);
      y += 35;
    }
  }
  const labels = ['Оплата', 'Поставка', 'Гарантия', 'Реквизиты'];
  const margin = letter ? 26 : 0;
  const termsWidth = W - 2 * margin;
  for (const [idx, value] of [t.payment, t.delivery, t.warranty, t.details].entries()) {
    if (!value.trim()) continue;
    const lines = wrap(labels[idx] + ': ' + value, termsWidth, t.fontSize + (letter ? 2 : 0));
    for (const line of lines) {
      if (y + line.h > bottom) y = sheet(false);
      if (y + line.h > bottom) throw invalid();
      y = draw([line], X + margin, y, termsWidth);
    }
    y += letter ? 5 : 3;
  }
}
