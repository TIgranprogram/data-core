import type { ClientSession, Connection, mongo } from 'mongoose';

/** Общая запись до чтения графа исключает встречные A→Б и Б→A в параллельных транзакциях. */
export async function lockBuilder(db: mongo.Db, session: ClientSession): Promise<void> {
  await db.collection('counters').updateOne({ entity: 'product-builder', prefix: 'composition', year: 0 },
    { $inc: { seq: 1 } }, { upsert: true, session });
}

/** Тот же барьер для добавления вложенных изделий через прежние редакторы. */
export function withProductGraphLock<T>(connection: Connection, operation: (session: ClientSession) => Promise<T>) {
  return connection.transaction(async session => {
    await lockBuilder(connection.db!, session);
    return operation(session);
  });
}
