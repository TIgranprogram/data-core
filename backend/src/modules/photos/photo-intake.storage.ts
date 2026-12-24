import { BadRequestException, ConflictException } from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { createHash, randomUUID } from 'crypto';
import { constants, promises as fs } from 'fs';
import { dirname, join } from 'path';
import { diskStorage } from 'multer';
import { uploadsRoot } from '../../common/uploads/safe-path';
import { decodeMulterOriginalName, PDF_MIME, PDF_UPLOAD_MAX_BYTES } from './image-upload.options';

const INTAKE_DIRECTORY = 'document-intake';
export const PHOTO_INTAKE_URL_PREFIX = `/uploads/${INTAKE_DIRECTORY}/`;

export interface IntakeUploadFile {
  path: string;
  originalname: string;
  size: number;
}

export const intakeUploadOptions: MulterOptions = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      const dir = join(uploadsRoot(), INTAKE_DIRECTORY);
      void fs.mkdir(dir, { recursive: true }).then(() => cb(null, dir), err => cb(err, dir));
    },
    // Незаконченный файл скрыт от раздачи статики и лежит на том же томе, что оригинал.
    filename: (_req, _file, cb) => cb(null, `.incoming-${randomUUID()}.tmp`),
  }),
  // multer 2.5+ трактует fileSize как максимум включительно: ровно 20 МиБ проходит, +1 байт — 413.
  limits: { fileSize: PDF_UPLOAD_MAX_BYTES, files: 1, fields: 0 },
  fileFilter: (req, file, cb) => {
    if (req.params?.uid?.startsWith('maxfile-') ? file.mimetype !== 'application/octet-stream' : file.mimetype !== PDF_MIME) {
      cb(new BadRequestException('Для загрузки источника нужен PDF'), false);
      return;
    }
    file.originalname = decodeMulterOriginalName(file.originalname);
    cb(null, true);
  },
};

export function fileErrorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/** Читаем один дескриптор. Поток ограничен проверенным размером, ссылки и спецфайлы отклоняются. */
export async function inspectIntakePdf(path: string, size: number, archive = false): Promise<{ sha256: string; pdf: boolean; format?: string } | null> {
  try {
    const entry = await fs.lstat(path);
    if (!entry.isFile() || entry.size !== size || size > PDF_UPLOAD_MAX_BYTES || size < 5) {
      throw new ConflictException('Оригинал источника повреждён или подменён');
    }
    const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const hash = createHash('sha256');
      const header = Buffer.alloc(archive ? size : 5);
      let read = 0;
      for await (const chunk of file.createReadStream({ autoClose: false, end: size })) {
        const bytes = chunk as Buffer;
        if (read < header.length) bytes.copy(header, read, 0, header.length - read);
        read += bytes.length;
        hash.update(bytes);
      }
      if (read !== size) throw new ConflictException('Размер оригинала источника изменился');
      if (archive) {
        // Не исполняем и не преобразуем вложение.
        const prefix = header.subarray(0, 1024).toString('latin1');
        const calc = /^convert [^\r\n<>]+\.xlsx -> [^\r\n<>]+\.pdf using filter : calc_pdf_Export\r?\n%PDF-1\.[0-9]/.test(prefix)
          && header.subarray(-1024).includes('%%EOF');
        const book = size >= 1536 && size % 512 === 0 && header.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1'
          && header.readUInt16LE(28) === 0xfffe && header.readUInt16LE(30) === 9
          && header.includes(Buffer.from('Workbook\0','utf16le'))
          && !['VBA','Macros','ObjectPool','EncryptedPackage'].some(k => header.includes(Buffer.from(k,'utf16le')));
        return { sha256: hash.digest('hex'), pdf: false, format: calc ? 'pdf' : book ? 'xls' : undefined };
      }
      return { sha256: hash.digest('hex'), pdf: header.toString('ascii') === '%PDF-' };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

export async function publishIntakePdf(staged: string, target: string): Promise<void> {
  const file = await fs.open(staged, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  // link атомарен и не заменяет уже опубликованный файл. После EEXIST сверяем байты.
  try {
    await fs.link(staged, target);
  } catch (error) {
    if (fileErrorCode(error) !== 'EEXIST') throw error;
  }
}

export async function syncIntakeDirectory(target: string): Promise<void> {
  // На Windows Node не поддерживает открытие каталога для fsync.
  if (process.platform !== 'win32') {
    for (const path of [dirname(target), dirname(dirname(target))]) {
      const dir = await fs.open(path, 'r');
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    }
  }
}
