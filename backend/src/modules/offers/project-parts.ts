import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsObject, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { createHash } from 'crypto';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';

export const PART_BYTES = 8 * 1024 * 1024;
const MAX_SIZE = 8 * PART_BYTES;
const ID = /^[0-9a-f]{32}$/;
const ttl = 10 * 60 * 1000;

class InputFile {
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(255) name!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(MAX_SIZE) size!: number;
  @ApiProperty() @Matches(/^[0-9a-f]{64}$/) sha256!: string;
}

export class ProjectAssembly {
  @ApiProperty() @Matches(ID) uploadId!: string;
  @ApiProperty({ type: [InputFile] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(11) @IsObject({ each: true })
  @ValidateNested({ each: true }) @Type(() => InputFile) files!: InputFile[];
}

// На сервере один процесс API. Временный буфер ограничен на весь процесс, без файлов в публичном каталоге.
@Injectable()
export class ProjectParts {
  private readonly batches = new Map<string, { parts: Map<number, Buffer>; timer: NodeJS.Timeout }>();
  private bytes = 0;

  private key(user: AuthenticatedUser, id: string) {
    if (!user.id || !ID.test(id)) throw new BadRequestException('Неверный идентификатор загрузки');
    return JSON.stringify([user.id, user.organizationId ?? null, id]);
  }

  private clear(key: string) {
    const batch = this.batches.get(key);
    if (!batch) return;
    clearTimeout(batch.timer);
    for (const data of batch.parts.values()) this.bytes -= data.length;
    this.batches.delete(key);
  }

  put(user: AuthenticatedUser, id: string, index: number, data?: Buffer) {
    const key = this.key(user, id);
    if (!Number.isInteger(index) || index < 0 || index >= 8 || !data?.length || data.length > PART_BYTES) {
      throw new BadRequestException('Проверьте номер и размер части');
    }
    let batch = this.batches.get(key);
    const previous = batch?.parts.get(index);
    if (previous && !data.equals(previous)) throw new ConflictException('Содержимое части изменилось. Начните загрузку заново');
    if (!previous && (this.bytes + data.length > 2 * MAX_SIZE || (!batch && this.batches.size >= 24))) {
      throw new ServiceUnavailableException('Завершите другие загрузки или повторите через 10 минут');
    }
    if (!batch) {
      batch = { parts: new Map(), timer: setTimeout(() => this.clear(key), ttl).unref() };
      this.batches.set(key, batch);
    }
    if (!previous) {
      batch.parts.set(index, data);
      this.bytes += data.length;
    }
    return { index, size: data.length };
  }

  collect(user: AuthenticatedUser, input: ProjectAssembly) {
    const key = this.key(user, input.uploadId);
    const parts = this.batches.get(key)?.parts;
    const size = input.files.reduce((sum, f) => sum + f.size, 0);
    if (size > MAX_SIZE) throw new BadRequestException('Комплект превышает 64 МБ');
    const count = Math.ceil(size / PART_BYTES);
    const missing = () => new ConflictException('Не все части получены. Загрузите комплект повторно');
    if (parts?.size !== count) throw missing();
    const data = Buffer.concat(Array.from({ length: count }, (_, i) => {
      const part = parts.get(i);
      if (part?.length !== Math.min(PART_BYTES, size - i * PART_BYTES)) throw missing();
      return part;
    }));
    let pos = 0;
    const [archive, ...documents] = input.files.map(f => {
      const buffer = data.subarray(pos, pos + f.size);
      pos += f.size;
      if (createHash('sha256').update(buffer).digest('hex') !== f.sha256) throw new BadRequestException('Не совпала контрольная сумма файла');
      // Путь импорта восстанавливает UTF-8 из заголовка multipart.
      return { buffer, originalname: Buffer.from(f.name, 'utf8').toString('latin1') };
    });
    this.clear(key);
    return { archive: archive.buffer, documents };
  }
}
