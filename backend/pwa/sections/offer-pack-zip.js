const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** zip «stored» без сжатия — как в xlsx-write.js. */
function zipStored(files) {
  const enc = new TextEncoder();
  const parts = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name); const { crc, blob } = f; const size = blob.size;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true); local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, blob);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  if (offset + cdSize + 22 > 0xffffffff) throw tooLarge();
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

const tooLarge = () => new Error('Для одного ZIP слишком много данных. Скачайте КП частями.');
const clean = value => String(value).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 100);

function fileName(row, byCompany, names) {
  const number = clean(row.number || row.id);
  const firm = byCompany && clean(row.companyName || '');
  const base = (firm ? firm + '_' : '') + (/^КП[- ]/i.test(number) ? number : 'КП-' + number);
  let name = base + '.pdf';
  for (let i = 2; names.has(name.toLowerCase()); i++) name = base + ' (' + i + ').pdf';
  names.add(name.toLowerCase());
  return name;
}

// Сохраняем исходные Blob. Буфер для CRC нужен только для одного PDF за раз.
export async function offerPdfArchive(rows, fetchBlob, { signal, onProgress, check, byCompany } = {}) {
  const items = rows.map(({ id, number, companyName }) => ({ id, number, companyName }));
  if (!items.length) throw new Error('Выберите КП.');
  if (items.length >= 65535) throw tooLarge();
  if (items.some(r => !r.id || !/^[a-z0-9_-]+$/i.test(r.id)) || new Set(items.map(r => r.id)).size !== items.length) {
    throw new Error('Список КП изменился. Обновите его и выберите КП заново.');
  }
  const names = new Set();
  const files = [];
  let size = 0;
  const decoder = new TextDecoder();
  for (const row of items) {
    signal?.throwIfAborted();
    check?.();
    const name = fileName(row, byCompany, names);
    const { blob } = await fetchBlob('/offers/' + row.id + '/pdf', { signal, fallback: name });
    size += blob.size;
    if (size > 0xffffffff) throw tooLarge();
    const data = new Uint8Array(await blob.arrayBuffer());
    if (decoder.decode(data.subarray(0, 5)) !== '%PDF-' || !decoder.decode(data.subarray(-1024)).trimEnd().endsWith('%%EOF')) {
      throw new Error('Не удалось получить полный PDF «' + name + '». Архив не скачан.');
    }
    signal?.throwIfAborted();
    check?.();
    files.push({ name, blob, crc: crc32(data) });
    onProgress?.(files.length, items.length);
  }
  return zipStored(files);
}
