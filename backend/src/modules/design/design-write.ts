import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Types, type ClientSession, type Connection, type mongo } from 'mongoose';
import { DESIGN_LINE_PROJECTION } from '../../common/design-line-policy';
import { claimWritableOrders, withOrderWrite } from '../../common/order-archive/write';
import { designLineAllowed, loadDesignProducts } from './design-lines';

interface Binding { _id?: unknown; orderId?: unknown; incomeId?: unknown; updatedAt?: unknown }

/** Включает старого владельца и новую позицию при привязке свободной задачи. */
export function withDesignWrite<T>(connection: Connection, before: Binding | null, target: Binding | null, write: (session: ClientSession, targetLine: mongo.Document | null) => Promise<T>) {
  return withOrderWrite(connection, [], async session => {
    const db = connection.db!;
    const stored = before?._id ? await db.collection('designtasks').findOne(
      { _id: new Types.ObjectId(String(before._id)) }, { session, projection: { orderId: 1, incomeId: 1, updatedAt: 1 } },
    ) : null;
    if (before && !stored) throw new NotFoundException('Задача не найдена');
    const owners: unknown[] = [];
    let targetLine: mongo.Document | null = null;
    for (const bind of [stored, target]) {
      if (!bind) continue;
      owners.push(bind.orderId);
      if (!bind.incomeId) continue;
      const isTarget = bind === target;
      const line = await db.collection('incomes').findOne(
        { _id: new Types.ObjectId(String(bind.incomeId)) },
        { session, projection: isTarget ? DESIGN_LINE_PROJECTION : { orderId: 1 } },
      );
      owners.push(line?.orderId);
      if (!isTarget) continue;
      if (!line || line.deletedAt != null) throw new NotFoundException('Позиция заказа не найдена');
      if (String(line.orderId ?? '') !== String(bind.orderId ?? ''))
        throw new ConflictException('Позиция сменила договор. Обновите задачу');
      targetLine = line;
    }
    await claimWritableOrders(db, session, owners);
    if (stored && before && (String(stored.incomeId ?? '') !== String(before.incomeId ?? '') || String(stored.orderId ?? '') !== String(before.orderId ?? '')
        || Number(stored.updatedAt ?? 0) !== Number(before.updatedAt ?? 0)))
      throw new ConflictException('Задача изменилась. Обновите карточку');
    if (targetLine) {
      if (targetLine.cancelledAt != null) throw new BadRequestException('Позиция заказа отменена');
      const products = await loadDesignProducts(db, [targetLine], session);
      if (!designLineAllowed(targetLine, products)) throw new BadRequestException('Проектирование доступно только для позиций с изделиями');
    }
    return write(session, targetLine);
  });
}
