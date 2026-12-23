import { Types } from 'mongoose';
import { orderPhotoIds } from './order-photos';

const companyId = new Types.ObjectId(), other = new Types.ObjectId();
const offer = { _id: new Types.ObjectId(), companyId };
const head = { offerId: offer._id, companyId };
const user = { id: String(other), role: 'manager', username: 'test', organizationId: String(companyId) };
const photoUrl = '/uploads/other/2026-12/frame.jpg';
const original = { _id: new Types.ObjectId(), variant: 'original', storageUrl: photoUrl, mimeType: 'image/jpeg' };
function store(files: unknown[]) {
  const find = jest.fn(() => ({ toArray: async () => files }));
  return { db: { collection: () => ({ find }) } as never, find };
}

describe('C366 · источники фотографий при конверсии КП', () => {
  it('отсекает чужую фирму, другой договор-источник и закрытый проект до поиска файлов', async () => {
    const { db, find } = store([original]);
    const rows = [{ photoUrl }];
    for (const [current, saved, order, actor] of [
      [offer, offer, head, { ...user, organizationId: String(other) }],
      [offer, offer, { ...head, offerId: other }, user],
      [offer, offer, { ...head, companyId: other }, user],
      [offer, { ...offer, companyId: other }, head, user],
      [offer, { ...offer, _id: other }, head, user],
      [{ ...offer, offerProjectId: other }, offer, head, user],
      [{ ...offer, sourceOfferProjectId: other }, offer, head, user],
    ] as const) {
      expect((await orderPhotoIds(db, current, saved, order, actor, rows)).size).toBe(0);
    }
    expect(find).not.toHaveBeenCalled();
  });

  it('не заменяет собственным фото каталог, вложения и закрытые источники', async () => {
    const { db, find } = store([original]);
    const rows = [{ photoUrl, productId: other }, { photoUrl, projectPhoto: {} }, { photoUrl, scopeState: 'excluded' },
      { photoUrl: '/uploads/other/../frame.jpg' }, { photoUrl: '/uploads/drawing/frame.jpg' },
      { photoUrl: '/uploads/frame.pdf' }, { photoUrl: 'https://example.invalid/frame.jpg' }];
    expect((await orderPhotoIds(db, offer, offer, head, user, rows)).size).toBe(0);
    expect(find).not.toHaveBeenCalled();
  });

  it('не переносит неоднозначный URL, вариант, документ или фото с другой фирмой', async () => {
    for (const files of [[original, original], ...[
      { variant: 'thumb' }, { parentPhotoId: other }, { companyId: other }, { mimeType: 'application/pdf' },
      { sourceDeleting: true }, { sourceProtected: true }, { intakeUid: 'source' }, { intakeAccount: 'source' },
    ].map(fields => [{ ...original, ...fields }])]) {
      const { db } = store(files);
      expect((await orderPhotoIds(db, offer, offer, head, user, [{ photoUrl }])).size).toBe(0);
    }
  });

  it('для повторных строк берёт один живой оригинал по точному адресу из снимка', async () => {
    const { db, find } = store([original]);
    const rows = [{ photoUrl }, { photoUrl }, { photoUrl: '/uploads/other/2026-12/absent.jpg' }];
    const ids = await orderPhotoIds(db, offer, offer, head, user, rows);
    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith({ storageUrl: { $in: [photoUrl, rows[2].photoUrl] }, deletedAt: null }, expect.anything());
    expect(ids.size).toBe(2);
    expect(ids.get(rows[0])?.id).toEqual(original._id);
    expect(ids.get(rows[1])?.id).toEqual(original._id);
    expect(ids.has(rows[2])).toBe(false);
  });
});
