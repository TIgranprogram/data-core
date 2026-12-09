import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Connection, Model, type PipelineStage, Types } from 'mongoose';
import { oid } from '../../common/list-query';
import { loadLinePhotos } from '../../common/photos';
import { scopeMatch, type StockScope } from '../../common/stock-scope';
import { type BasketRowDto, type CreateBasketDto, type SubmitBasketDto, type UpdateBasketDto } from './dto-baskets';
import { SupplyBasket } from './supply-basket.schema';
import { SupplyService } from './supply.service';

type Basket = SupplyBasket & { _id: Types.ObjectId };
const conflict = () => new ConflictException('Корзина изменилась или уже отправлена — обновите её');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function normalizedRows(rows: BasketRowDto[]): BasketRowDto[] {
  return rows.map(({ materialId, qty, name, article, unit, category, type, grade, supplierId, supplierName, orderLengthM, pipe }) => ({
    materialId: materialId.toLowerCase(), qty, name, article, unit, category, type, grade,
    supplierId: supplierId?.toLowerCase() ?? null, supplierName, orderLengthM,
    pipe: pipe ? { unitMode: pipe.unitMode, lengthM: pipe.lengthM, material: pipe.material } : pipe,
  }));
}

@Injectable()
export class SupplyBasketService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(SupplyBasket.name) private readonly model: Model<SupplyBasket>,
    private readonly supply: SupplyService,
  ) {}

  async onModuleInit() {
    // В production autoIndex отключён; создаём только индекс новой служебной коллекции.
    await this.model.createIndexes();
  }

  private present(basket: Basket, photos?: Awaited<ReturnType<typeof loadLinePhotos>>) {
    const { _id, state, rows, revision, createdAt, updatedAt, createdBy, updatedBy } = basket;
    return { id: String(_id), state, rows: photos ? rows.map(row => ({ ...row, photo: photos.get(row.materialId) ?? null })) : rows,
      revision, createdAt, updatedAt, createdBy, updatedBy };
  }

  private async photos(baskets: Basket[]) {
    const ids = [...new Set(baskets.flatMap(basket => basket.materialIds.map(String)))].map(id => new Types.ObjectId(id));
    const db = this.connection.db!;
    const materials = ids.length ? await db.collection('materials').find({ _id: { $in: ids }, deletedAt: null }, { projection: { photoIds: 1 } }).toArray() : [];
    return loadLinePhotos(db, materials);
  }

  private async presentOne(basket: Basket) {
    return this.present(basket, await this.photos([basket]));
  }

  private async assertMaterials(ids: Types.ObjectId[], scope: StockScope | null, requireActive = false) {
    if (!ids.length || (!scope && !requireActive)) return;
    const filter = { _id: { $in: ids }, deletedAt: null };
    const materials = this.connection.db!.collection('materials');
    if (requireActive && await materials.countDocuments(filter) !== ids.length) {
      throw new BadRequestException('Некоторых позиций нет в каталоге');
    }
    if (scope && await materials.countDocuments({ $and: [filter, scopeMatch(scope)] }) !== ids.length) {
      throw new ForbiddenException('В корзине есть позиции вне доступного склада');
    }
  }

  private async data(input: BasketRowDto[], scope: StockScope | null) {
    const rows = normalizedRows(input);
    const materialIds = [...new Set(rows.map(row => row.materialId))].map(id => new Types.ObjectId(id));
    await this.assertMaterials(materialIds, scope, true);
    return { rows, materialIds };
  }

  private async load(id: string) {
    const basket = await this.model.findById(oid(id, 'корзины')).lean().exec();
    if (!basket || basket.state === 'removed') throw new NotFoundException('Корзина не найдена');
    return basket;
  }

  private async draft(id: string, scope: StockScope | null, revision?: number) {
    const basket = await this.load(id);
    await this.assertMaterials(basket.materialIds, scope);
    if (revision !== undefined && (basket.state !== 'draft' || basket.revision !== revision)) throw conflict();
    if (basket.state !== 'draft') throw new NotFoundException('Корзина не найдена');
    return basket;
  }

  async list(scope: StockScope | null) {
    const pipeline: PipelineStage[] = [{ $match: { state: 'draft' } }];
    // Вне складской области корзина скрыта целиком: частичный показ был бы опасен при сохранении всех строк.
    if (scope) pipeline.push(
      { $lookup: { from: 'materials', localField: 'materialIds', foreignField: '_id', as: 'materials' } },
      { $match: { $nor: [{ materials: { $elemMatch: { $nor: [{ $and: [{ deletedAt: null }, scopeMatch(scope)] }] } } }],
        $expr: { $eq: [{ $size: '$materials' }, { $size: '$materialIds' }] } } },
      { $unset: 'materials' },
    );
    pipeline.push({ $sort: { updatedAt: -1, _id: -1 } });
    const baskets = await this.model.aggregate<Basket>(pipeline).exec();
    const photos = await this.photos(baskets);
    const items = baskets.map(basket => this.present(basket, photos));
    return { items, total: items.length };
  }

  async get(id: string, scope: StockScope | null) {
    return this.presentOne(await this.draft(id, scope));
  }

  async create(dto: CreateBasketDto, actor: string, scope: StockScope | null) {
    const actorId = oid(actor, 'сотрудника');
    const _id = dto.clientUid ? new Types.ObjectId(hash(`C301:create:${actorId}:${dto.clientUid.toLowerCase()}`).slice(0, 24)) : new Types.ObjectId();
    const createHash = dto.clientUid ? hash(JSON.stringify(normalizedRows(dto.rows))) : undefined;
    const replay = async () => {
      if (!createHash) return null;
      const existing = await this.model.findById(_id).lean().exec();
      if (!existing) return null;
      if (existing.createHash !== createHash || existing.state !== 'draft') throw conflict();
      await this.assertMaterials(existing.materialIds, scope);
      return this.presentOne(existing);
    };
    const previous = await replay();
    if (previous) return previous;
    const data = await this.data(dto.rows, scope);
    try {
      const basket = await this.model.create({ _id, revision: 1, state: 'draft', ...data, createdBy: actorId, updatedBy: actorId, createHash });
      return this.presentOne(basket);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        const winner = await replay();
        if (winner) return winner;
      }
      throw error;
    }
  }

  async update(id: string, dto: UpdateBasketDto, actor: string, scope: StockScope | null) {
    const { _id } = await this.draft(id, scope, dto.revision);
    const data = await this.data(dto.rows, scope);
    const basket = await this.model.findOneAndUpdate({ _id, revision: dto.revision, state: 'draft' }, {
      $set: { ...data, updatedBy: oid(actor, 'сотрудника') }, $inc: { revision: 1 },
    }, { new: true }).lean().exec();
    if (!basket) throw conflict();
    return this.presentOne(basket);
  }

  async remove(id: string, rawRevision: string, scope: StockScope | null) {
    const revision = Number(rawRevision);
    if (typeof rawRevision !== 'string' || !/^[1-9]\d{0,15}$/.test(rawRevision) || !Number.isSafeInteger(revision)) {
      throw new BadRequestException('Укажите актуальную версию корзины');
    }
    const { _id, createHash } = await this.draft(id, scope, revision);
    const filter = { _id, revision, state: 'draft' };
    // Запоздалый повтор создания по ключу не должен вернуть удалённую корзину на доску.
    const changed = createHash
      ? (await this.model.updateOne(filter, { $set: { state: 'removed', rows: [], materialIds: [] } }).exec()).modifiedCount
      : (await this.model.deleteOne(filter).exec()).deletedCount;
    if (!changed) throw conflict();
  }

  async submit(id: string, dto: SubmitBasketDto, actor: string, scope: StockScope | null) {
    const items = dto.items.map(line => ({ materialId: line.materialId.toLowerCase(), qty: line.qty,
      supplierId: line.supplierId?.toLowerCase(), note: line.note?.trim() || undefined }));
    const submitHash = hash(JSON.stringify({ revision: dto.revision, items }));
    const basket = await this.load(id);
    await this.assertMaterials(basket.materialIds, scope);
    const receipt = (current: Basket) => {
      if (current.submitHash !== submitHash || !current.receipt) throw conflict();
      return { items: current.receipt, total: current.receipt.length };
    };
    if (basket.state === 'submitted') return receipt(basket);
    if (basket.revision !== dto.revision) throw conflict();

    const byMaterial = new Map<string, { qty: number; supplierId?: string }>();
    for (const row of basket.rows) {
      const previous = byMaterial.get(row.materialId);
      const supplierId = row.supplierId ?? undefined;
      if (previous && previous.supplierId !== supplierId) {
        throw new BadRequestException('Для одной позиции укажите одного поставщика или разделите корзину');
      }
      byMaterial.set(row.materialId, { qty: (previous?.qty ?? 0) + row.qty, supplierId });
    }
    if (items.length !== byMaterial.size || new Set(items.map(item => item.materialId)).size !== items.length || items.some(item => {
      const expected = byMaterial.get(item.materialId);
      return !expected || item.qty !== Number(expected.qty.toPrecision(15)) || item.supplierId !== expected.supplierId;
    })) throw new BadRequestException('Строки отправки не совпадают с сохранённой корзиной');

    const planned = await this.supply.planBasketRequests(items, scope, actor);
    const outcome = await this.connection.transaction(async session => {
      // Захват корзины, создание заявок и сохранение квитанции — один commit.
      // После ошибки записи ни одна заявка не остаётся, а корзину можно исправить.
      const claimed = await this.model.updateOne({ _id: basket._id, revision: dto.revision, state: 'draft' },
        { $set: { state: 'submitted', rows: [], submitHash, updatedBy: oid(actor, 'сотрудника') } }, { session }).exec();
      if (!claimed.modifiedCount) {
        const current = await this.model.findById(basket._id).session(session).lean().exec();
        if (!current || current.state !== 'submitted') throw conflict();
        return { result: receipt(current) };
      }
      const created = await this.supply.insertBasketRequests(planned, scope, session);
      const responses = created.map(doc => ({ id: String(doc._id), num: doc.num!, materialId: String(doc.materialId),
        qty: doc.qty, unit: doc.unit, status: 'requested' as const, ...(doc.supplierId ? { supplierId: String(doc.supplierId) } : {}) }));
      await this.model.updateOne({ _id: basket._id }, { $set: { receipt: responses } }, { session }).exec();
      return { result: { items: responses, total: responses.length }, created };
    });
    if (outcome.created) await this.supply.notifyBasketRequests(outcome.created, actor);
    return outcome.result;
  }
}
