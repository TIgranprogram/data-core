import type { Connection } from 'mongoose';
import { Types } from 'mongoose';
import { oid } from '../../common/list-query';
import type { Entry } from './supply-imports-views';

const actions: Record<string, string> = { payment: 'Оплата', stock: 'Приход', direct: 'Прямая поставка', cancel: 'Отмена' };

/** Только после проверки целого счёта и отбора страницы. У источника свой id, он не является id счёта. */
export async function visibleImportHistory(connection: Connection, rows: Entry[], organizationId?: string | null) {
  const page = new Map<string, Entry[]>();
  for (const row of rows) {
    const id = row.invoiceId || row.existingInvoiceId;
    if (!id) continue;
    const entries = page.get(id) || [];
    entries.push(row);
    page.set(id, entries);
  }
  if (page.size) {
    const events = await connection.db!.collection('supplyimportactionresults').find(
      { invoiceId: { $in: [...page.keys()] } }, { projection: { invoiceId: 1, actor: 1, action: 1, date: 1, ok: 1 } },
    ).toArray();
    for (const event of events) for (const row of page.get(event.invoiceId) || []) {
      row.history.push({
        date: event.date, actor: event.actor, result: (actions[event.action] || 'Операция') + (event.ok ? ' выполнена' : ' отклонена'),
      });
    }
  }

  // События счёта показываем один раз. Имена в истории оригиналов очищаем так же, как в квитанции.
  const visible = rows.flatMap(row => [row, ...(row.reviewSources || [])]);
  const actors = new Set(visible.flatMap(r => r.history.flatMap(e => e.actor && Types.ObjectId.isValid(e.actor) ? [e.actor] : [])));
  // У части аккаунтов вместо имени при создании подставляли логин. Его не выводим.
  const users = actors.size ? await connection.db!.collection('users').aggregate([
    { $match: { _id: { $in: [...actors].map(id => oid(id)) }, deletedAt: null, accountType: { $ne: 'device' },
      ...(organizationId ? { organizationId: oid(organizationId) } : {}) } },
    { $project: {
      displayName: { $cond: [{ $eq: ['$displayName', '$username'] }, null, '$displayName'] },
      fullName: { $cond: [{ $eq: ['$fullName', '$username'] }, null, '$fullName'] },
    } },
  ]).toArray() : [];
  const names = new Map(users.map(u => [String(u._id), String(u.displayName || u.fullName || '').trim()]));
  for (const row of visible) {
    row.history = row.history.map(({ date, result, actor, kinds }) => ({
      date, result, ...(kinds ? { kinds } : {}), ...(actor ? { actorName: names.get(actor) || 'Сотрудник' } : {}),
    })).sort((a, b) => Number(a.date) - Number(b.date));
  }
}
