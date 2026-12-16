import { BadRequestException } from '@nestjs/common';
import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';

const inflate = promisify(inflateRaw);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface ZipEntry {
  size: number;
  read(): Promise<Buffer>;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new BadRequestException('Повреждён или не поддерживается ZIP проекта');
}

// Только обычные однодисковые ZIP (store/deflate). Читаем в памяти, пути на диске не создаём.
// Сверяем локальные заголовки с каталогом до распаковки, включая имена и границы данных.
export function zipEntries(zip: Buffer, maxEntries: number, maxBytes: number): Map<string, ZipEntry> {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06'), zip.length - 22);
  check(end >= 0 && end + 22 + zip.readUInt16LE(end + 20) === zip.length && zip.readUInt32LE(end + 4) === 0);
  const count = zip.readUInt16LE(end + 10);
  const directory = zip.readUInt32LE(end + 16);
  check(count > 0 && count <= maxEntries && count === zip.readUInt16LE(end + 8));
  check(directory + zip.readUInt32LE(end + 12) === end);

  const entries = new Map<string, ZipEntry>();
  const names = new Set<string>();
  const spans: { start: number; stop: number }[] = [];
  let pos = directory;
  let total = 0;
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && zip.readUInt32LE(pos) === 0x02014b50 && zip.readUInt16LE(pos + 34) === 0);
    const flags = zip.readUInt16LE(pos + 8);
    const method = zip.readUInt16LE(pos + 10);
    const crc = zip.readUInt32LE(pos + 16);
    const packed = zip.readUInt32LE(pos + 20);
    const size = zip.readUInt32LE(pos + 24);
    const length = zip.readUInt16LE(pos + 28);
    const mode = zip.readUInt32LE(pos + 38) >>> 28;
    const start = zip.readUInt32LE(pos + 42);
    check((flags & ~0x080e) === 0 && (method === 8 || (method === 0 && size === packed)));
    check(length > 0 && length <= 1024 && pos + 46 + length <= end);
    const raw = zip.subarray(pos + 46, pos + 46 + length);
    const name = utf8.decode(raw);
    const key = name.normalize('NFC').toLowerCase();
    const folder = name.endsWith('/');
    check(mode === 0 || mode === (folder ? 4 : 8));
    check(!folder || !size);
    check(!/[\\:\p{Cc}]/u.test(name) && !(folder ? name.slice(0, -1) : name).split('/').some(s => !s || s === '.' || s === '..'));
    if (names.has(key)) throw new BadRequestException('Повторяется имя файла в ZIP проекта');
    names.add(key);
    total += size;
    if (total > maxBytes) throw new BadRequestException('Превышен размер файлов после распаковки проекта');

    check(start + 30 <= directory && zip.readUInt32LE(start) === 0x04034b50);
    check(flags === zip.readUInt16LE(start + 6) && method === zip.readUInt16LE(start + 8));
    check(length === zip.readUInt16LE(start + 26) && raw.equals(zip.subarray(start + 30, start + 30 + length)));
    const from = start + 30 + length + zip.readUInt16LE(start + 28);
    let stop = from + packed;
    check(stop <= directory);
    // В потоковых ZIP поля CRC и размеров находятся после данных.
    let fields = start + 14;
    if (flags & 8) {
      fields = stop + (zip.readUInt32LE(stop) === 0x08074b50 ? 4 : 0);
      stop = fields + 12;
      check(stop <= directory);
    }
    check(crc === zip.readUInt32LE(fields) && packed === zip.readUInt32LE(fields + 4) && size === zip.readUInt32LE(fields + 8));
    spans.push({ start, stop });
    entries.set(name, {
      size,
      async read() {
        const input = zip.subarray(from, from + packed);
        const data = method === 0 ? input : await inflate(input, { maxOutputLength: Math.max(size, 1) });
        check(data.length === size && crc32(data) === crc);
        return data;
      },
    });
    pos += 46 + length + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
  }
  check(pos === end);
  spans.sort((a, b) => a.start - b.start);
  check(spans.every(({ start }, i) => start === (i ? spans[i - 1].stop : 0)));
  check(spans[count - 1].stop === directory);
  return entries;
}
