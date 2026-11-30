import { Types } from 'mongoose';
import { orderPositionThumbs } from './order-position-thumbs';

it('выбирает фото одной пачкой для текущей страницы и сохраняет порядок договоров и позиций', async () => {
  const id = () => new Types.ObjectId();
  const [first, second, single, empty] = Array.from({ length: 4 }, id);
  const photos = Array.from({ length: 6 }, (_, n) => ({ _id: id(), storageUrl: `/uploads/${n}.jpg` }));
  const row = (orderId: Types.ObjectId, lineNo: number, picture: number) =>
    ({ _id: id(), orderId, lineNo, photoIds: [photos[picture]._id] });
  const rows = [row(second, 3, 4), row(first, 3, 1), row(second, 1, 2), row(first, 2, 0),
    row(second, 2, 3), row(first, 1, 0), row(single, 1, 5), { _id: id(), orderId: empty }];
  const cursor = (values: unknown[]) => ({ toArray: async () => values });
  const readLines = jest.fn(() => cursor(rows));
  const readPhotos = jest.fn((query: Record<string, unknown>) => cursor(query.parentPhotoId
    ? [{ parentPhotoId: photos[0]._id, variant: 'thumb', storageUrl: '/uploads/small.jpg' }] : photos));
  const db = { collection: (name: string) => ({ find: name === 'incomes' ? readLines : readPhotos }) };
  const groups = new Map([['24-26', [first, second]], ['25-26', [single]], ['26-26', [empty]]]);
  const thumbs = await orderPositionThumbs(db as never, groups);
  expect(readLines).toHaveBeenCalledTimes(1);
  expect(readLines).toHaveBeenCalledWith(
    { orderId: { $in: [first, second, single, empty] }, deletedAt: null, cancelledAt: null },
    { projection: { orderId: 1, lineNo: 1, createdAt: 1, photoIds: 1, productId: 1 } },
  );
  expect(readPhotos).toHaveBeenCalledTimes(2);
  expect(thumbs.get('24-26')).toEqual(['/uploads/small.jpg', '/uploads/small.jpg', '/uploads/1.jpg',
    '/uploads/2.jpg', '/uploads/3.jpg', '/uploads/4.jpg']);
  expect(thumbs.get('25-26')).toEqual(['/uploads/5.jpg']);
  expect(thumbs.get('26-26')).toEqual([]);
});
