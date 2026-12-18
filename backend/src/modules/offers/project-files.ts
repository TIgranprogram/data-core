import { ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Types, type ClientSession, type Connection } from 'mongoose';
import type { ImportedProject } from './project-import';

type Db = NonNullable<Connection['db']>;
type Part = { _id: string; data: Buffer };
const chunk = 4 * 1024 * 1024;
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// Двоичные файлы не публикуются в /uploads. Все части и проект фиксируются одной транзакцией.
export function projectFileBatch() {
  const parts: Part[] = [];
  function add(data: Buffer) {
    const id = new Types.ObjectId().toHexString();
    for (let i = 0; i < data.length; i += chunk) {
      parts.push({ _id: id + '-' + i / chunk, data: data.subarray(i, i + chunk) });
    }
    return { id, size: data.length, sha: hash(data) };
  }
  return {
    add,
    async write(db: Db, session: ClientSession) {
      if (parts.length) await db.collection<Part>('offerprojectfiles').insertMany(parts, { session });
    },
  };
}

export function prepareProjectFiles(src: ImportedProject, archive: Buffer) {
  const { add, write } = projectFileBatch();
  const lines = src.lines.map(({ image, ...fields }) => ({ ...fields, image: image ? add(image) : null }));
  const documents = src.documents.map(({ name, buffer }) => ({ name, ...add(buffer) }));
  const digest = hash(JSON.stringify({
    title: src.title, lines: lines.map(l => ({ ...l, image: l.image?.sha })),
    documents: documents.map(d => [d.name, d.sha]),
  }));
  return { lines, documents, digest, archive: add(archive), write };
}

export type ProjectFile = { id: string; size: number; sha: string };
export async function readProjectFiles(db: Db, files: ProjectFile[], session?: ClientSession) {
  const keys = files.map(file => Array.from({ length: Math.ceil(file.size / chunk) }, (_, n) => file.id + '-' + n));
  const result = new Map<string, Buffer>();
  if (!files.length) return result;
  const parts = await db.collection<Part>('offerprojectfiles').find({ _id: { $in: keys.flat() } }, { promoteBuffers: true, session }).toArray();
  const byId = new Map(parts.map(p => [p._id, p.data]));
  for (const [i, file] of files.entries()) {
    if (result.has(file.id)) continue;
    const bytes = Buffer.concat(keys[i].map(id => byId.get(id) ?? Buffer.alloc(0)));
    if (bytes.length !== file.size || hash(bytes) !== file.sha) {
      throw new ConflictException('Файл проекта повреждён или недоступен. Выгрузка остановлена');
    }
    result.set(file.id, bytes);
  }
  return result;
}

export async function readProjectFile(db: Db, file: ProjectFile) {
  return (await readProjectFiles(db, [file])).get(file.id)!;
}
