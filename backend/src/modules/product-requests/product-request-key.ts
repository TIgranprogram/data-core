import type { ClientSession, mongo } from 'mongoose';

const RESERVATIONS = 'product_request_title_reservations';

class FirstReservationConflict extends Error {
  constructor(readonly original: unknown) { super('Конкурентная первая резервация названия заявки'); }
}

export async function prepareProductRequestCollections(db: mongo.Db, requests: string) {
  for (const collection of [RESERVATIONS, requests]) {
    try {
      // MongoDB 4.4 должна видеть обе коллекции до первой бизнес-транзакции.
      await db.createCollection(collection, { writeConcern: { w: 'majority' } });
    } catch (error) {
      if ((error as { code?: number }).code !== 48) throw error;
    }
  }
}

export async function reserveProductRequestKey(db: mongo.Db, titleKey: string, session: ClientSession) {
  try {
    // Встроенный уникальный _id сериализует даже первую запись. $inc берёт тот же замок и при повторе.
    await db.collection<{ _id: string; revision: number }>(RESERVATIONS).updateOne({ _id: titleKey }, { $inc: { revision: 1 } }, { upsert: true, session });
  } catch (error) {
    const e = error as { code?: number; keyPattern?: Record<string, number>; keyValue?: Record<string, unknown> };
    if (e.code === 11000 && e.keyPattern?._id === 1 && e.keyValue?._id === titleKey) throw new FirstReservationConflict(error);
    throw error;
  }
}

/** Первый конкурентный upsert может вернуть E11000 без транзитной метки MongoDB. Повтор открывает новую сессию. */
export async function retryProductRequestCreation<T>(transaction: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await transaction(); }
    catch (error) {
      if (!(error instanceof FirstReservationConflict)) throw error;
      if (attempt >= 4) throw error.original;
    }
  }
}
