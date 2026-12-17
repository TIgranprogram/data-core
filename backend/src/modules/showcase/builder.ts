import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types, type ClientSession, type Connection } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { lockBuilder } from '../../common/catalog/product-graph-lock';
import { oid } from '../../common/list-query';
import { commitProductBuilder } from '../../common/product-owner-port';
import { effectiveRoles } from '../../common/roles-hierarchy';
import { stockScopeFor } from '../../common/stock-scope';
import { MAX_PARTS } from '../../common/work-route-rows';
import { clean, type Db, type Doc } from './showcase-common';
import { array, assemble, check, checkVersion, editableRows, fields, list, nameKey, readRows, selectedRows, sourceRows, versionOf, type Fields } from './builder-model';
import { active, displayRow, organization, references } from './builder-references';

async function options(db: Db, user?: AuthenticatedUser, session?: ClientSession) {
  const projection = { name: 1 };
  const names = await db.collection('dict_values').find({ dict: 'productParts', deletedAt: null }, { projection, session }).toArray();
  const scope = stockScopeFor(user);
  const categories = await db.collection('categories').find({ type: 'material', deletedAt: null, isActive: { $ne: false },
    ...(scope ? { _id: { $in: scope.categoryIds.map(id => new Types.ObjectId(id)) } } : {}) }, { projection, session }).toArray();
  return [
    ...names.map(x => ({ id: 'part:' + x._id, name: clean(x.name), source: 'Справочник частей' })),
    ...categories.map(x => ({ id: 'category:' + x._id, name: clean(x.name), source: 'Категория склада' })),
  ].filter(x => x.name).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

async function product(db: Db, id: string, user?: AuthenticatedUser, session?: ClientSession) {
  const source = await db.collection<Doc>('products').findOne({ _id: oid(id, 'изделия'), ...active, ...organization(user) }, { session });
  if (!source) throw new NotFoundException('Изделие недоступно');
  return source;
}

export async function readBuilder(db: Db, id: string, user: AuthenticatedUser) {
  const source = await product(db, id, user);
  const { rows } = sourceRows(source);
  const [choices, refs] = await Promise.all([options(db, user), references(db, rows, user)]);
  const canEdit = user.keyScope?.access !== 'read' && (user.isOwner === true || effectiveRoles(user.role).includes('manager'));
  return { id: String(source._id), name: clean(source.name), sku: clean(source.sku), version: versionOf(source), canEdit, canSelect: canEdit,
    parts: array(source.parts).map(p => ({ id: String(p._id), name: clean(p.name) })),
    options: choices, rows: rows.map(r => displayRow(r, refs)) };
}

async function resolveParts(db: Db, source: Doc, input: unknown, user: AuthenticatedUser, session: ClientSession) {
  const existing = new Map(array(source.parts).map(p => [String(p._id), p]));
  const parts = new Map<string, Fields>();
  const names = new Set<string>();
  const choices = await options(db, user, session);
  for (const p of list(input, MAX_PARTS)) {
    fields(p, ['id', 'optionId', 'name']);
    check(typeof p.id === 'string' && p.id && p.id.length <= 120 && !parts.has(p.id), 'Неверный или повторный ключ части');
    const before = existing.get(p.id);
    check(typeof p.name === 'string' && clean(p.name) && clean(p.name).length <= 120, 'Название части должно содержать от 1 до 120 знаков');
    const name = clean(p.name);
    const key = nameKey(name);
    check(!names.has(key), 'Часть «' + name + '» уже есть');
    names.add(key);
    if (before) {
      check(name === clean(before.name) && !p.optionId, 'У существующей части нельзя подменять название или источник');
      parts.set(p.id, before);
      continue;
    }
    check(/^tmp-.+/.test(p.id), 'Неизвестная часть изделия');
    const part: Fields = { _id: new Types.ObjectId(), name, qty: 1, checked: false };
    if (p.optionId) {
      const match = choices.find(x => x.id === p.optionId);
      check(match && match.name === name, 'Часть недоступна или её название изменилось. Повторите выбор');
      const [kind, id] = match.id.split(':');
      part[kind === 'part' ? 'partId' : 'categoryId'] = new Types.ObjectId(id);
    } else {
      if (stockScopeFor(user)) throw new ForbiddenException('Для создания части нужны права на справочники');
      if (choices.some(x => nameKey(x.name) === key)) throw new ConflictException('Такая часть уже есть. Выберите её из списка');
      const now = new Date();
      const saved = await db.collection('dict_values').insertOne({ dict: 'productParts', name, deletedAt: null, createdAt: now, updatedAt: now }, { session });
      part.partId = saved.insertedId;
    }
    parts.set(p.id, part);
  }
  for (const [id, part] of existing) {
    if (parts.has(id)) continue;
    if (part.lineId || array(source.workTypes).some(w => String(w.partRowId) === id) ||
      array(source.composition).some(l => array(l.placements).some(p => String(p.partRowId) === id))) {
      throw new ConflictException('С частью связаны позиции или работы. Сначала освободите часть и сохраните изменения');
    }
  }
  return parts;
}

export async function saveBuilder(connection: Connection, id: string, body: unknown, user: AuthenticatedUser) {
  fields(body, ['version', 'parts', 'rows']);
  const db = connection.db!;
  try {
    await connection.transaction(async session => {
      await lockBuilder(db, session);
      const source = await product(db, id, user, session);
      checkVersion(source, body.version);
      const old = editableRows(source);
      const parts = await resolveParts(db, source, body.parts, user, session);
      const rows = readRows(body.rows, old, parts);
      const refs = await references(db, rows, user, session, source._id);
      await commitProductBuilder(db, source._id, assemble(source, [...parts.values()], rows, refs), session);
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new ConflictException('Конструктор изменился. Обновите карточку');
    throw error;
  }
  return readBuilder(db, id, user);
}

export async function buildVariantComposition(db: Db, source: Doc, body: unknown, session: ClientSession, user?: AuthenticatedUser) {
  if (user?.organizationId && source.organizationId && String(source.organizationId) !== user.organizationId) {
    throw new NotFoundException('Изделие недоступно');
  }
  fields(body, ['version', 'choices']);
  checkVersion(source, body.version);
  const rows = selectedRows(body.choices, editableRows(source));
  const refs = await references(db, rows, user, session, source._id);
  return assemble(source, array(source.parts), rows, refs);
}
