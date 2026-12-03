import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';
import { suppressAttachedMarks, type AttachmentMarks } from './passport-attached-marks';

export function checkPassportPackBytes(bytes: number) {
  if (bytes > 128 * 1024 * 1024) {
    throw new PayloadTooLargeException('Объём PDF превышает 128 МБ — выберите меньше паспортов за один раз');
  }
}

/** Читаем по одному исходнику, ограничивая суммарный размер перед разбором следующего PDF. */
export class PassportOrderPages {
  private bytes = 0;

  private constructor(private readonly target: PDFDocument) {}

  static async create(title: string) {
    const target = await PDFDocument.create();
    target.setTitle(title);
    return new PassportOrderPages(target);
  }

  async append(buf: Buffer, marks?: AttachmentMarks) {
    this.bytes += buf.length;
    checkPassportPackBytes(this.bytes);
    try {
      if (buf.lastIndexOf('%%EOF') === -1) throw new Error();
      const source = await PDFDocument.load(buf, { throwOnInvalidObject: true });
      const indices = source.getPageIndices();
      if (!indices.length) throw new Error();
      if (marks) await suppressAttachedMarks(source, marks);
      const pages = await this.target.copyPages(source, indices);
      for (const page of pages) this.target.addPage(page);
    } catch (error) {
      if (marks) throw new BadRequestException('Не удалось подготовить готовый PDF с выбранными печатью и подписью. Проверьте исходный файл.');
      throw new BadRequestException('Не удалось прочитать страницы PDF — проверьте целостность файла и защиту паролем');
    }
  }

  async save() {
    const bytes = await this.target.save();
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
}
