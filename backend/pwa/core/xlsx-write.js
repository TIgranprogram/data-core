/**
 * Запись таблицы в настоящий .xlsx в браузере, без библиотек (TASKS МВ.5): zip без сжатия + минимальный набор XML.
 * Числа пишутся числами (Excel считает суммы), даты — текстом «21.10.2026», первая строка — заголовки (жирные, закреплены).
 *   downloadXlsx('Заявки 21.10.2026.xlsx', [['№', 'Наименование'], [1, 'Болт']])
 */
const enc = new TextEncoder();
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** zip «stored» (метод 0): [{ name, data: Uint8Array }] → Blob. */
function zip(files) {
  const parts = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name); const crc = crc32(f.data); const size = f.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); // UTF-8 имена
    local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true); local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, f.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const col = (i) => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

const imageRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';

const photoColumnWidth = 16;
const photoColumnPixels = photoColumnWidth * 7; // Calibri 11: максимальная ширина цифры 7 px.
const imageRowHeight = row => Math.min(409, Math.max(62, Math.ceil(String(row[0] ?? '').length / 48) * 16));
const centeredOffset = (available, size) => Math.round(Math.max(0, available - size) / 2 * 9525);

function imageParts(images, column, rows) {
  if (!images.length) return null;
  const media = new Map();
  const anchors = images.map(({ row, data, width, height }) => {
    if (!media.has(data)) media.set(data, media.size + 1);
    const id = media.get(data);
    const left = centeredOffset(photoColumnPixels, width);
    const top = centeredOffset(imageRowHeight(rows[row]) * 96 / 72, height);
    return `<xdr:oneCellAnchor><xdr:from><xdr:col>${column}</xdr:col><xdr:colOff>${left}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${top}</xdr:rowOff></xdr:from><xdr:ext cx="${width * 9525}" cy="${height * 9525}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${row + 1}" name="Фото ${row + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
  }).join('');
  const rels = body => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  const imagesRels = [...media.values()].map(id => `<Relationship Id="rId${id}" Type="${imageRel}image" Target="../media/image${id}.png"/>`).join('');
  return {
    types: '<Default Extension="png" ContentType="image/png"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>',
    files: x => [
      { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: x(rels(`<Relationship Id="rId1" Type="${imageRel}drawing" Target="../drawings/drawing1.xml"/>`)) },
      { name: 'xl/drawings/drawing1.xml', data: x(`<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${imageRel.slice(0, -1)}">${anchors}</xdr:wsDr>`) },
      { name: 'xl/drawings/_rels/drawing1.xml.rels', data: x(rels(imagesRels)) },
      ...[...media].map(([data, id]) => ({ name: `xl/media/image${id}.png`, data })),
    ],
  };
}

const baseStyles = '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>';
const plainStyles = baseStyles + '<fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs>';

function pictureStyles() {
  const pattern = '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF1F8"/><bgColor indexed="64"/></patternFill></fill></fills>';
  const ruled = '<bottom style="thin"><color rgb="FFD8E1EA"/></bottom>';
  const divider = '<left style="thin"><color rgb="FF8596AA"/></left>';
  const borders = '<borders count="3"><border/><border>' + ruled + '</border><border>' + divider + ruled + '</border></borders>';
  const xf = (font, fill, border, wrap) =>
    `<xf fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${wrap ? ' wrapText="1"' : ''}/></xf>`;
  return baseStyles + pattern + borders + '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="6"><xf/>' +
    xf(1, 2, 1, true) + xf(0, 0, 1, true) + xf(0, 0, 1, false) + xf(1, 2, 2, true) + xf(0, 0, 2, true) +
    '</cellXfs>';
}

/** Строки → .xlsx (Blob). Значение-число → число, остальное — текст. */
export function buildXlsx(rows, sheet = 'Лист1', { images = [], imageColumn = 1, dividerColumn = -1 } = {}) {
  const pictures = imageParts(images, imageColumn, rows);
  const rowSize = (row, index) => pictures ? ` ht="${index ? imageRowHeight(row) : 34}" customHeight="1"` : '';
  const xmlRows = rows.map((r, ri) => `<row r="${ri + 1}"${rowSize(r, ri)}>${r.map((v, ci) => {
    const ref = col(ci) + (ri + 1);
    const style = pictures ? ri === 0 ? (ci === dividerColumn ? 4 : 1)
      : ci === dividerColumn ? 5 : ci === 0 ? 2 : 3 : ri === 0 ? 1 : 0;
    const st = style ? ` s="${style}"` : '';
    if (v === null || v === undefined || v === '') return pictures ? `<c r="${ref}"${st}/>` : '';
    return typeof v === 'number' && Number.isFinite(v) ? `<c r="${ref}"${st}><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const widths = (rows[0] || []).map((_, ci) => pictures && ci === imageColumn ? photoColumnWidth : Math.min(60, Math.max(pictures && ci === dividerColumn ? 16 : 8, ...rows.slice(0, 200).map((r) => String(r[ci] ?? '').length + 2))));
  const x = (s) => enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + s);
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return zip([
    { name: '[Content_Types].xml', data: x(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${pictures?.types || ''}</Types>`) },
    { name: '_rels/.rels', data: x('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
    { name: 'xl/workbook.xml', data: x(`<workbook ${ns}><sheets><sheet name="${esc(sheet.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '))}" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: x('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
    { name: 'xl/styles.xml', data: x(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pictures ? pictureStyles() : plainStyles}</styleSheet>`) },
    { name: 'xl/worksheets/sheet1.xml', data: x(`<worksheet ${ns}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${xmlRows}</sheetData>${pictures ? '<drawing r:id="rId1"/>' : ''}</worksheet>`) },
    ...(pictures?.files(x) || []),
  ]);
}

export function downloadXlsx(name, rows, sheet, options) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(buildXlsx(rows, sheet, options)); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
