import { Types, type mongo } from 'mongoose';
import { safeUploadPath } from '../../common/uploads/safe-path';
import { ARCHIVES } from '../../common/order-archive/collections';
import { UPLOAD_DIR } from '../photos/image-upload.options';

type Candidate = { _id: Types.ObjectId; storedPath: string };
const idKey = (id: unknown) => String(id).toLowerCase();
const fileKey = (url: unknown) => safeUploadPath(url, UPLOAD_DIR);
const collation = { locale: 'en', strength: 2 };
// Печать читает legacy URL через safeUploadPath, включая повторные «/» и компоненты «./».
const attachmentUrl = /^\/uploads\/(?:\/|\.\/)*attachments\//;

/** Читаем исходные BSON-типы. Старые ссылки могут хранить ID строкой. */
export async function attachmentsInUse(db: mongo.Db, candidates: Candidate[]): Promise<Set<string>> {
  const ids = candidates.flatMap(({ _id }) => [_id, idKey(_id)]);
  const archives = db.collection(ARCHIVES);
  const passports = db.collection('productpassports');
  const selection = 'passportSelection.attachmentId';
  const archivedSelection = `lines.${selection}`;
  const snapshotId = 'attachments._id';
  const idMatch = { $in: ids };
  const archiveFile = { kind: 'attachment', sourceId: idMatch };
  const [incomeIds, archivedIds, snapshotIds, files, printed, revisions, archivedPrinted, archivedRevisions] = await Promise.all([
    db.collection('incomes').distinct(selection, { [selection]: idMatch }, { collation }),
    archives.distinct(archivedSelection, { [archivedSelection]: idMatch }, { collation }),
    archives.distinct(snapshotId, { [snapshotId]: idMatch }, { collation }),
    archives.aggregate<{ _id: unknown }>([
      { $match: { files: { $elemMatch: archiveFile } } },
      { $unwind: '$files' },
      { $match: { 'files.kind': 'attachment', 'files.sourceId': idMatch } },
      { $group: { _id: '$files.sourceId' } },
    ], { collation }).toArray(),
    passports.distinct('printFile.path', { 'printFile.path': attachmentUrl }),
    passports.distinct('revisions.data.printFile.path', { 'revisions.data.printFile.path': attachmentUrl }),
    archives.distinct('passports.printFile.path', { 'passports.printFile.path': attachmentUrl }),
    archives.distinct('passports.revisions.data.printFile.path', { 'passports.revisions.data.printFile.path': attachmentUrl }),
  ]);
  const protectedIds = new Set([...incomeIds, ...archivedIds, ...snapshotIds, ...files.map(({ _id }) => _id)].map(idKey));
  const protectedPaths = new Set([...printed, ...revisions, ...archivedPrinted, ...archivedRevisions].map(fileKey).filter(Boolean));
  return new Set(candidates.filter(row => protectedIds.has(idKey(row._id)) || protectedPaths.has(fileKey(`/uploads/${row.storedPath}`))).map(row => idKey(row._id)));
}
