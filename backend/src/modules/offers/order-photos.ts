import type { Connection, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';

type Db = NonNullable<Connection['db']>;
type Source = { _id?: unknown; companyId?: unknown; offerProjectId?: unknown; sourceOfferProjectId?: unknown };
type Line = { productId?: unknown; projectPhoto?: unknown; photoUrl?: unknown; scopeState?: unknown };
type Contract = Record<string, unknown>;

// Выбор файла в позиции КП загружает оригинал без назначения (other). Старые загрузки лежат в корне.
function imageUrl(row: Line) {
  if (row.productId || row.projectPhoto || row.scopeState === 'excluded' || typeof row.photoUrl !== 'string') return;
  if (/^\/uploads\/(?:other\/\d{4}-\d{2}\/)?[a-zA-Z0-9][a-zA-Z0-9_-]*\.(?:jpe?g|png|webp)$/.test(row.photoUrl)) return row.photoUrl;
}

/** Только при создании из доступного КП. Ключ — сама исходная строка, не её название или номер. */
export async function orderPhotoIds(db: Db, current: Source, source: Source, head: Contract,
  user: AuthenticatedUser, rows: Line[]) {
  const result = new Map<Line, { id: Types.ObjectId; companyId: string }>();
  const company = String(current.companyId || ''), offer = String(current._id || '');
  if (!company || !offer || current.offerProjectId || current.sourceOfferProjectId ||
      (user.organizationId && user.organizationId !== company) ||
      String(source.companyId) !== company || String(source._id) !== offer ||
      String(head.companyId) !== company || String(head.offerId) !== offer) return result;

  const urls = [...new Set(rows.map(imageUrl).filter((url): url is string => !!url))];
  if (!urls.length) return result;
  const originals = await db.collection('photos').find({ storageUrl: { $in: urls }, deletedAt: null },
    { projection: { storageUrl: 1, mimeType: 1, variant: 1, parentPhotoId: 1, sourceProtected: 1, sourceDeleting: 1,
      intakeUid: 1, intakeAccount: 1, companyId: 1 } }).toArray();
  const byUrl = new Map<string, Types.ObjectId | null>();
  for (const p of originals) {
    const url = String(p.storageUrl);
    const mime = 'image/' + url.slice(url.lastIndexOf('.') + 1).replace(/^jpg$/, 'jpeg');
    const eligible = !byUrl.has(url) && p.variant === 'original' && !p.parentPhotoId &&
      !p.sourceProtected && !p.sourceDeleting && !p.intakeUid && !p.intakeAccount &&
      (!p.companyId || String(p.companyId) === company) && (!p.mimeType || p.mimeType === mime);
    byUrl.set(url, eligible ? p._id : null);
  }
  for (const row of rows) {
    const id = byUrl.get(imageUrl(row) || '');
    if (id) result.set(row, { id, companyId: company });
  }
  return result;
}
