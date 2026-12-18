import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import {
  accentText, allPrices, companyText, description, projectCalculation, reviewText, sourceUrl, thumbnails, variants, type ProjectExport,
} from './project-export-data';

const navy = '11334B', teal = '076C70', white = 'FFFFFF', mist = 'EFF5F8', muted = '456072';
const amber = 'FFF0C2', rust = '874511', ink = '153348', blue = '185997';
const money = '#,##0.00;[Red](#,##0.00);0.00';
const pct = '0.00%;[Red](0.00%);0%';
const widths = [8, 21, 54, 18, 9, 11, 20, 22, 18, 14, 29, 34];
const labels = ['№', 'Вид', 'Наименование и характеристики', 'Артикул', 'Ед.', 'Кол-во', 'Цена, ₽', 'Сумма, ₽',
  'База, ₽', 'Наценка', 'Источник цены и ключ строки', 'Проверить'];
const color = (rgb: string) => ({ argb: 'FF' + rgb });

function paint(cell: ExcelJS.Cell, bg: string, fg: string, size: number, bold: boolean, align: 'left' | 'center' | 'right') {
  cell.font = { name: 'Calibri', size, bold, color: color(fg) };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: color(bg) };
  cell.alignment = { vertical: 'middle', wrapText: true, horizontal: align, indent: align === 'center' ? 0 : 1 };
}

function band(sheet: ExcelJS.Worksheet, row: number, first: number, last: number, text: string,
  bg: string, fg: string, size: number, bold = false, right = false) {
  if (last > first) sheet.mergeCells(row, first, row, last);
  const cell = sheet.getCell(row, first);
  cell.value = text;
  paint(cell, bg, fg, size, bold, right ? 'right' : 'left');
}

function formula(expression: string, result: number | null): ExcelJS.CellFormulaValue {
  return { formula: expression, result: result ?? '' };
}

// Длинный текст делим между строками листа, не дублируя количество и сумму.
// Excel ограничивает высоту строки 409 пунктами.
function sections(value: string, width: number, limit = 21) {
  const parts: { text: string; lines: number }[] = [];
  let text = '', lines = 0;
  for (const paragraph of value.split('\n')) {
    let tail = paragraph;
    do {
      const capacity = width * (limit - lines);
      let cut = Math.min(tail.length, capacity);
      if (cut < tail.length) {
        const space = tail.lastIndexOf(' ', cut - 1);
        if (space > cut - width) cut = space + 1;
      }
      const chunk = tail.slice(0, cut);
      text += (lines ? '\n' : '') + chunk;
      lines += Math.max(1, Math.ceil(chunk.length / width));
      tail = tail.slice(cut);
      if (lines >= limit || tail) {
        parts.push({ text, lines });
        text = ''; lines = 0;
      }
    } while (tail);
  }
  if (lines) parts.push({ text, lines });
  return parts;
}

function headingHeight(text: string, width: number, minimum: number) {
  const count = text.split('\n').reduce((n, s) => n + Math.max(1, Math.ceil(s.length / width)), 0);
  return Math.min(405, Math.max(minimum, 17 * count + 12));
}

async function workbook(project: ProjectExport, client: boolean, draft = false) {
  const book = new ExcelJS.Workbook();
  book.calcProperties.fullCalcOnLoad = true;
  const images = (await thumbnails(project)).map(buffer => buffer && book.addImage({ base64: buffer.toString('base64'), extension: 'png' }));
  const companies = variants(project);
  const priceFormat = client ? '#,##0.00" руб."' : money;
  const end = client ? 8 : 12;
  const checking = !client || (draft && !allPrices(project));
  const mergeArticle = client && !project.lines.some(line => line.article);
  for (const [index, company] of companies.entries()) {
    const { rows, priced, total } = projectCalculation(project, company);
    const t = client ? company.template : undefined;
    const accent = client ? 'E6E6E6' : navy;
    const contrast = t ? accentText(t.accent).slice(1) : white;
    const size = t?.fontSize ?? 10;
    const lineHeight = Math.max(17, size * 1.8);
    const maxLines = Math.floor(385 / lineHeight);
    const right = t?.photoSide === 'right';
    const photo = right ? 4 : 2, productCol = right ? 2 : 3, article = productCol + 1;
    const pictureWidth = t?.layout === 'compact' ? 84 : t?.layout === 'photo' ? 168 : 120;
    const columns = (right ? [0, 2, 3, 1, 4, 5, 6, 7] : labels.map((_, i) => i)).slice(0, end);
    const name = company.name.replace(/[\\/?*\[\]:']/g, ' ').trim() || 'Расчёт';
    const sheet = book.addWorksheet(client ? 'КП' : (String(index + 1) + ' · ' + name).slice(0, 31), {
      views: [{ state: 'frozen', ySplit: 6, showGridLines: false, zoomScale: client ? 90 : 75 }],
      properties: { tabColor: color(t ? accent : teal), defaultRowHeight: 20 },
      pageSetup: { orientation: client && t?.layout !== 'photo' ? 'portrait' : 'landscape', paperSize: 9,
        fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        margins: { top: 0.35, bottom: 0.5, left: 0.3, right: 0.3, header: 0.15, footer: 0.22 } },
    });
    sheet.pageSetup.printTitlesRow = '1:6';
    sheet.headerFooter.oddFooter = (checking ? '&LДля проверки' : '&LКоммерческое предложение') + '&RСтраница &P из &N';
    sheet.columns = columns.map(i => ({ width: i === 1 ? Math.ceil((pictureWidth + 24) / 7) : widths[i] }));
    band(sheet, 1, 1, end - 2, client && !project.companies.length ? 'Спецификация' : company.name, accent, contrast, 15, true);
    band(sheet, 1, end - 1, end, checking ? 'ДЛЯ ПРОВЕРКИ' : 'СПЕЦИФИКАЦИЯ', checking ? amber : accent, checking ? rust : contrast, 11, true, true);
    const title = 'Коммерческое предложение' + (company.number && !checking ? ' № ' + company.number : '');
    band(sheet, 2, 1, end, title, client ? mist : teal, t ? ink : white, 18, true);
    band(sheet, 3, 1, end, project.title, mist, ink, 12, true);
    band(sheet, 4, 1, client ? end : 7, project.customer ? 'Заказчик  ·  ' + project.customer : client ? '' : 'Уточнить заказчика',
      project.customer || client ? white : amber, project.customer || client ? muted : rust, 11);
    if (!client) {
      band(sheet, 4, 8, 9, 'Наценка компании', mist, muted, 10, true, true);
      const markup = sheet.getCell('J4');
      markup.value = company.markupPct / 100;
      markup.numFmt = pct;
      paint(markup, 'E2F3F4', blue, 11, true, 'center');
      band(sheet, 4, 11, end, 'Редакция ' + project.revision, mist, muted, 10, false, true);
    }
    const note = checking
      ? ['Для проверки', 'Позиций с ценой в рублях — ' + priced + ' из ' + rows.length, ...(client ? [] : project.issues)].join('   •   ')
      : 'Цены и суммы указаны в рублях';
    band(sheet, 5, 1, end, note, checking ? amber : white, checking ? rust : muted, 10, checking);
    [headingHeight(company.name, 69, 34), 38, headingHeight(project.title, 106, 31),
      headingHeight(project.customer, 105, 26), headingHeight(note, 176, 23), 32]
      .forEach((height, i) => { sheet.getRow(i + 1).height = height; });
    if (client && !project.customer) sheet.getRow(4).height = 5;
    columns.forEach((column, i) => {
      const cell = sheet.getCell(6, i + 1);
      cell.value = client ? labels[column].replace(', ₽', '') : labels[column];
      paint(cell, accent, contrast, 10, true, 'center');
      if (t) cell.border = { bottom: { style: 'thin', color: color(t.accent.slice(1)) } };
    });

    if (mergeArticle) sheet.mergeCells(6, productCol, 6, article);
    let n = 7;
    for (const [i, { line, price, amount }] of rows.entries()) {
      const details = description(line);
      const estimate = checking && line.estimated && price != null;
      const caption = estimate && client ? 'Ориентировочно\n' : '';
      const product = sections(caption + line.name + (details ? '\n' + details : ''),
        Math.floor((mergeArticle ? 52 : 39) * 10 / size), maxLines);
      const checks = client ? [] : sections(reviewText(line), 25);
      const source = client ? '' : [line.priceSource || (line.priceUrl ? 'Открыть источник' : ''), line.sourceKey].filter(Boolean).join('\n');
      const sources = client ? [] : sections(source, 22);
      const url = client ? undefined : sourceUrl(line.priceUrl);
      const parts = Math.max(product.length, checks.length, sources.length);
      for (let part = 0; part < parts; part++, n++) {
        const bg = i % 2 ? mist : white;
        const row = sheet.getRow(n);
        const textLines = Math.max(product[part]?.lines || 0, checks[part]?.lines || 0, sources[part]?.lines || 0,
          part ? 0 : Math.ceil(line.article.length / 13), part ? 0 : Math.ceil(line.sourceNo.length / 6));
        row.height = Math.min(405, Math.max(part ? 32 : pictureWidth * 0.625 + 27, textLines * lineHeight + 16));
        for (let col = 1; col <= end; col++) {
          const cell = row.getCell(col);
          const warn = (estimate && !part && (col === 7 || col === 8 || (!client && col === 9)))
            || (draft && !part && [7, 8].includes(col) && price == null) || !client && !part && ((col === 2 && !line.image) || (col === 3 && !line.description)
            || (col === 4 && !line.article) || ([7, 8, 9].includes(col) && price == null)
            || (col === 12 && !!checks[0]?.text));
          const fg = warn ? rust : col === 8 ? teal : (!client && [6, 9, 10].includes(col)) ? blue : ink;
          paint(cell, warn ? amber : bg, fg, col >= 11 ? 9 : col === productCol ? size : 10, col === 8,
            [productCol, 11, 12].includes(col) ? 'left' : [7, 8, 9].includes(col) ? 'right' : 'center');
          if (part === parts - 1) cell.border = { bottom: { style: 'thin', color: color('D0DEE6') } };
        }
        if (mergeArticle) sheet.mergeCells(n, productCol, n, article);
        row.getCell(productCol).value = product[part]?.text || '';
        if (!client) {
          const text = sources[part]?.text || '';
          row.getCell(11).value = text && url ? { text, hyperlink: url } : text;
          if (url) row.getCell(11).font = { name: 'Calibri', size: 9, underline: true, color: color(blue) };
          row.getCell(12).value = checks[part]?.text || '';
        }
        if (part) continue;
        row.getCell(1).value = line.sourceNo;
        const image = images[i];
        if (image != null) {
          const height = pictureWidth * 5 / 6;
          // Якорь Excel в EMU: дробные координаты ExcelJS искажают отступы при нестандартной высоте строк.
          const top = Math.round((row.height - height * 0.75) * 12700 / 2);
          const anchor = (x: number, y: number) => ({
            nativeCol: photo - 1, nativeRow: n - 1, nativeColOff: x * 9525, nativeRowOff: top + y * 9525,
          } as ExcelJS.Anchor);
          // У xdr:oneCellAnchor ExcelJS пишет лишний editAs, из-за которого часть редакторов пропускает все фото.
          sheet.addImage(image, { tl: anchor(12, 0), br: anchor(12 + pictureWidth, height), editAs: 'oneCell' });
        }
        if (!mergeArticle) row.getCell(article).value = line.article || null;
        row.getCell(5).value = line.unit;
        row.getCell(6).value = line.quantity;
        row.getCell(6).numFmt = Number.isInteger(line.quantity) ? '0' : '0.0##';
        if (client) {
          row.getCell(7).value = price;
        } else {
          row.getCell(9).value = line.basePrice;
          row.getCell(9).numFmt = money;
          row.getCell(10).value = line.markupPct || line.basePrice != null ? (line.markupPct ?? 0) / 100 : null;
          row.getCell(10).numFmt = pct;
          row.getCell(7).value = formula(`IF(ISNUMBER(I${n}),ROUND(ROUND(I${n}*(1+J${n}),2)*(1+$J$4),2),"")`, price);
        }
        row.getCell(7).numFmt = priceFormat;
        row.getCell(8).value = formula(`IF(ISNUMBER(G${n}),ROUND(G${n}*F${n},2),"")`, amount);
        row.getCell(8).numFmt = priceFormat;
      }
    }
    const range = 'H7:H' + (n - 1);
    band(sheet, n, 1, 7, (checking ? 'Итого по указанным ценам' : 'Итого') + (client ? '' : ', ₽'), accent, contrast, 12, true, true);
    const sum = sheet.getCell(n, 8);
    sum.value = formula(`IF(COUNT(${range}),ROUND(SUM(${range}),2),"")`, total);
    sum.numFmt = priceFormat;
    paint(sum, client ? accent : teal, white, 11, true, 'right');
    if (!client) band(sheet, n, 9, end, 'Для проверки', navy, white, 10);
    sheet.getRow(n).height = 36;
    for (const paragraph of companyText(company)) {
      for (const part of sections(paragraph, Math.floor(1000 / size), maxLines)) {
        band(sheet, ++n, 1, end, part.text, n % 2 ? mist : white, ink, size);
        sheet.getRow(n).height = part.lines * lineHeight + 16;
      }
    }
    if (client) {
      sheet.eachRow(row => row.eachCell({ includeEmpty: true }, cell => {
        if (!cell.isMerged || cell.master === cell) cell.font = { ...cell.font, color: color('000000') };
      }));
    }
    sheet.pageSetup.printArea = 'A1:' + (client ? 'H' : 'L') + n;
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

export function projectExcel(project: ProjectExport) {
  return workbook(project, false);
}

export async function projectClientExcel(project: ProjectExport, draft = false) {
  if (project.companies.length > 1 || !project.lines.length || (!draft && (!project.companies.length || project.lines.some(row => row.basePrice == null)))) {
    throw new BadRequestException('Для заказчика нужна одна фирма и цены по всем позициям');
  }
  return workbook(project, true, draft);
}
