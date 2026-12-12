import { PREFIX } from '../core/api.js';
import { photoUrl } from '../core/photo-url.js';
import { downloadXlsx } from '../core/xlsx-write.js';

const WIDTH = 96;
const HEIGHT = 68;
const WORKERS = 4;
const SOURCE_LIMIT = 512;
const INPUT_LIMIT = 3 * 1024 * 1024;
const WORKBOOK_IMAGE_LIMIT = 8 * 1024 * 1024;
const IMAGE_WAIT = 4000;
const JOB_WAIT = 20000;
const SIDE_LIMIT = 8192;
const PIXEL_LIMIT = 24000000;
let activeDecodes = 0;

function allowedSource(value) {
  if (typeof value !== 'string' || /%(?:2f|5c|25)|\\/i.test(value.split(/[?#]/, 1)[0])) return null;
  try {
    const url = new URL(photoUrl(value), location.origin);
    if (url.origin !== location.origin || url.username || url.password) return null;
    if (!url.pathname.startsWith(PREFIX + '/uploads/') && !url.pathname.startsWith('/uploads/')) return null;
    return url.href;
  } catch { return null; }
}

function imageSizeAllowed(width, height) {
  return width > 0 && height > 0 && width <= SIDE_LIMIT && height <= SIDE_LIMIT && width * height <= PIXEL_LIMIT;
}

function jpegSizeAllowed(data) {
  if (data.byteLength < 4 || data.getUint16(0) !== 0xffd8) return false;
  for (let at = 2; at + 3 < data.byteLength;) {
    if (data.getUint8(at++) !== 0xff) return false;
    while (at < data.byteLength && data.getUint8(at) === 0xff) at++;
    if (at + 2 >= data.byteLength) return false;
    const type = data.getUint8(at++);
    if (type === 0xda || type === 0xd9 || type === 0xd8) return false;
    const length = data.getUint16(at);
    if (length < 2 || at + length > data.byteLength) return false;
    // SOF0/SOF1/SOF2: последовательный и прогрессивный JPEG.
    if (type >= 0xc0 && type <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(type)) {
      return type <= 0xc2 && length >= 8 && imageSizeAllowed(data.getUint16(at + 5), data.getUint16(at + 3));
    }
    at += length;
  }
  return false;
}

function webpSizeAllowed(data) {
  if (data.byteLength < 20 || data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57454250) return false;
  if (data.getUint32(4, true) + 8 !== data.byteLength) return false;
  let canvas, image;
  for (let at = 12; at + 8 <= data.byteLength;) {
    const tag = data.getUint32(at), size = data.getUint32(at + 4, true);
    at += 8;
    if (at + size > data.byteLength) return false;
    if (tag === 0x414e494d || tag === 0x414e4d46) return false; // ANIM, ANMF
    if (tag === 0x56503858) { // VP8X
      if (canvas || size !== 10 || (data.getUint8(at) & 2)) return false; // анимацию не декодируем
      canvas = [1 + (data.getUint32(at + 3, true) >>> 8), 1 + (data.getUint32(at + 6, true) >>> 8)];
      if (!imageSizeAllowed(...canvas)) return false;
    }
    if (tag === 0x56503820) { // VP8
      if (image || size < 10 || (data.getUint8(at) & 1)
        || data.getUint16(at + 3) !== 0x9d01 || data.getUint8(at + 5) !== 0x2a) return false;
      image = [data.getUint16(at + 6, true) & 0x3fff, data.getUint16(at + 8, true) & 0x3fff];
    }
    if (tag === 0x5650384c) { // VP8L
      if (image || size < 5 || data.getUint8(at) !== 0x2f) return false;
      const bits = data.getUint32(at + 1, true);
      image = [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
    }
    at += size + (size % 2);
  }
  return image && imageSizeAllowed(...image) && (!canvas || canvas.every((size, i) => size === image[i]));
}

function pngSizeAllowed(data) {
  if (data.byteLength < 33 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a
    || data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452
    || !imageSizeAllowed(data.getUint32(16), data.getUint32(20))) return false;
  for (let at = 33; at + 12 <= data.byteLength;) {
    const size = data.getUint32(at), tag = data.getUint32(at + 4);
    if (tag === 0x49484452 || tag === 0x6163544c || tag === 0x6663544c || tag === 0x66644154) return false;
    at += size + 12;
    if (tag === 0x49454e44) return size === 0 && at === data.byteLength;
  }
  return false;
}

async function safeImageSize(blob) {
  const data = new DataView(await blob.arrayBuffer());
  if (blob.type === 'image/jpeg') return jpegSizeAllowed(data);
  if (blob.type === 'image/webp') return webpSizeAllowed(data);
  return pngSizeAllowed(data);
}

async function imageBlob(response) {
  if (!response.ok || !response.body) return null;
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) return null;
  if (Number(response.headers.get('content-length')) > INPUT_LIMIT) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks, { type });
      size += value.byteLength;
      if (size > INPUT_LIMIT) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

async function thumbnail(url, signal) {
  const response = await fetch(url, {
    signal, redirect: 'error', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Cache-Control': 'no-store' },
  });
  const blob = await imageBlob(response);
  if (!blob?.size || signal.aborted || !await safeImageSize(blob) || signal.aborted || activeDecodes >= WORKERS) return null;
  // createImageBitmap не принимает signal. Слот остаётся занятым до закрытия bitmap, даже после таймаута.
  activeDecodes++;
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
    if (signal.aborted || !imageSizeAllowed(bitmap.width, bitmap.height)) return null;
    const scale = Math.min(1, WIDTH / bitmap.width, HEIGHT / bitmap.height);
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    const height = canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return png && !signal.aborted ? { width, height, data: new Uint8Array(await png.arrayBuffer()) } : null;
  } finally {
    bitmap?.close();
    activeDecodes--;
  }
}

async function limitedPhoto(url, job, sameSession) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  job.addEventListener('abort', stop, { once: true });
  let timer;
  try {
    if (job.aborted || !sameSession()) return null;
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => { stop(); resolve(null); }, IMAGE_WAIT);
      controller.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    return await Promise.race([thumbnail(url, controller.signal).catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
    job.removeEventListener('abort', stop);
    stop();
  }
}

export async function exportCartWithPhotos({ columns, lines }, sessionSignal, sameSession) {
  const images = new Array(lines.length);
  const cache = new Map();
  let bytes = 0, next = 0;
  const job = new AbortController();
  const stop = () => job.abort();
  sessionSignal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, JOB_WAIT);
  const load = url => {
    if (cache.has(url)) return cache.get(url);
    if (cache.size >= SOURCE_LIMIT || bytes >= WORKBOOK_IMAGE_LIMIT) return null;
    const result = limitedPhoto(url, job.signal, sameSession).then(pic => {
      if (!pic || bytes + pic.data.byteLength > WORKBOOK_IMAGE_LIMIT) return null;
      bytes += pic.data.byteLength;
      return pic;
    });
    cache.set(url, result);
    return result;
  };
  const worker = async () => {
    while (!job.signal.aborted && sameSession() && next < lines.length) {
      const i = next++;
      const urls = new Set(lines[i].photos.flatMap(({ thumb, url }) => [allowedSource(thumb), allowedSource(url)]).filter(Boolean));
      for (const url of urls) {
        const pic = await load(url);
        if (job.signal.aborted || !sameSession()) return;
        if (!pic) continue;
        images[i] = { ...pic, row: i + 1 };
        break;
      }
    }
  };
  try { await Promise.all(Array.from({ length: WORKERS }, worker)); }
  finally {
    clearTimeout(timer);
    sessionSignal.removeEventListener('abort', stop);
    stop();
  }
  if (!sameSession()) return { cancelled: true };
  const embedded = images.filter(Boolean);
  const rows = lines.map(({ cells }) => embedded.length ? [cells[0], '', ...cells.slice(1)] : cells);
  if (embedded.length) rows.unshift([columns[0], 'Фото', ...columns.slice(1)]);
  else rows.unshift(columns);
  downloadXlsx('Корзина.xlsx', rows, 'Заявки', { images: embedded, dividerColumn: columns.length });
  return { skipped: lines.length - embedded.length };
}
