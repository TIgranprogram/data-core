import { BadRequestException } from '@nestjs/common';
import type { Connection, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';

export type InvoiceExtraField = { name: string; value: string };
export const invoiceFieldScope = (user?: Pick<AuthenticatedUser, 'id' | 'organizationId'>) =>
  user?.organizationId ? 'org:' + user.organizationId : user?.id ? 'user:' + user.id : undefined;
const presets = ['Адрес доставки', 'Контактное лицо'];
const cleaned = (name: string) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ');
const nameKey = (name: string) => cleaned(name).toLocaleLowerCase('ru-RU');

/** Ключ — для группировки, имя и значение — снимок в самом документе. */
export function prepareInvoiceExtras(fields: InvoiceExtraField[], previous: InvoiceExtraField[] = []) {
  const keys = new Set<string>();
  return fields.map(field => {
    if (!field || typeof field.name !== 'string' || typeof field.value !== 'string') throw new BadRequestException('Некорректное дополнительное поле');
    const name = cleaned(field.name);
    const key = nameKey(name);
    const value = field.value.trim();
    if (name.length > 80 || value.length > 1000) throw new BadRequestException('Слишком длинное название или значение дополнительного поля');
    if (!name || !value) throw new BadRequestException('Укажите название и значение дополнительного поля');
    if (key === 'доставка' && !previous.some(old => nameKey(old.name) === key && old.value === value)) {
      throw new BadRequestException('Укажите стоимость доставки в строке услуги «Доставка»');
    }
    if (keys.has(key)) throw new BadRequestException('В счёте уже есть поле «' + name + '»');
    keys.add(key);
    return { key, name, value };
  });
}

/** Имена выводятся из зафиксированных документов одной области, значения остальных счетов не читаются. */
export async function visibleInvoiceExtras(connection: Connection, scope: string, id: Types.ObjectId, withNames: boolean) {
  const invoices = connection.db!.collection('supplyinvoices');
  const [record, names] = await Promise.all([
    invoices.findOne({ _id: id, extraFieldScope: scope, deletedAt: null }, { projection: { extraFields: 1 } }),
    withNames ? invoices.aggregate<{ _id: string; name: string }>([
      { $match: { extraFieldScope: scope } }, { $project: { 'extraFields.key': 1, 'extraFields.name': 1 } },
      { $sort: { _id: 1 } }, { $unwind: '$extraFields' },
      { $group: { _id: '$extraFields.key', name: { $first: '$extraFields.name' } } },
    ]).toArray() : [],
  ]);
  const labels = new Map(presets.map(name => [nameKey(name), name]));
  for (const entry of names) if (entry._id !== 'доставка' && !labels.has(entry._id)) labels.set(entry._id, entry.name);
  return { ...(record?.extraFields?.length ? { extraFields: record.extraFields.map(({ name, value }: InvoiceExtraField) => ({ name, value })) } : {}),
    ...(withNames ? { extraFieldNames: [...labels.values()].sort((a, b) => a.localeCompare(b, 'ru')) } : {}) };
}
