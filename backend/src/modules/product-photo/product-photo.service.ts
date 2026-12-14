import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type ClientSession } from 'mongoose';
import { ProductPhoto, ProductPhotoDocument } from './product-photo.schema';
import { claimProductPhotoVersion } from '../product';
import { checkPurposeKind, purposeFilter } from './product-photo-purpose';

export interface UpsertProductPhotoDto {
  productId: string;
  photoId?: string;
  url?: string;
  caption?: string;
  isMain?: boolean;
  sortOrder?: number;
  purpose?: string;
  kind?: string;
}

const isShowcase = (d: { purpose?: string | null }) => !d.purpose || d.purpose === 'showcase';
const guardedKind = (purpose: unknown, kind: unknown) => purpose === 'passport' && ['overview', 'dimensions', 'foundation', 'mounting', 'module'].includes(String(kind));

@Injectable()
export class ProductPhotoService {
  constructor(
    @InjectModel(ProductPhoto.name) private readonly model: Model<ProductPhotoDocument>,
  ) {}

  /** Общий product-write сериализует ручную связь с импортом и выпуском паспорта. */
  private async passportWrite<T>(productId: Types.ObjectId, write: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.model.db.startSession();
    let result!: T;
    try {
      await session.withTransaction(async () => {
        await claimProductPhotoVersion(this.model.db.db!, productId, session);
        result = await write(session);
      });
      return result;
    } finally { await session.endSession(); }
  }

  async upsert(dto: UpsertProductPhotoDto): Promise<ProductPhotoDocument> {
    checkPurposeKind(dto.purpose, dto.kind);
    const productId = new Types.ObjectId(dto.productId);
    const purpose = dto.purpose && dto.purpose !== 'showcase' ? dto.purpose : undefined;
    if (dto.isMain && !purpose) {
      // главное — только среди витринных фото; рисунки паспорта главными не бывают
      await this.model.updateMany({ productId, ...purposeFilter() }, { $set: { isMain: false } }).exec();
    }
    const data = {
      productId,
      photoId: dto.photoId ? new Types.ObjectId(dto.photoId) : undefined,
      url: dto.url,
      caption: dto.caption,
      isMain: purpose ? false : dto.isMain ?? false,
      sortOrder: dto.sortOrder ?? 0,
      ...(purpose ? { purpose } : {}),
      ...(dto.kind ? { kind: dto.kind } : {}),
    };
    if (purpose === 'passport' && dto.kind === 'module') {
      if (!data.photoId || data.url) throw new BadRequestException('Выберите оригинал рисунка для модуля');
      const photoId = data.photoId;
      return this.passportWrite(productId, async session => {
        const key = { productId, photoId, purpose: 'passport', kind: 'module', deletedAt: null };
        const existing = await this.model.findOne(key).sort({ _id: 1 }).session(session).exec();
        const photos = this.model.db.db!.collection('photos');
        const original = { _id: photoId, deletedAt: null, sourceDeleting: { $ne: true }, parentPhotoId: null, variant: { $in: [null, 'original'] } };
        if (existing) {
          if (!await photos.findOne(original, { session, projection: { _id: 1 } })) throw new BadRequestException('Оригинал рисунка недоступен');
          return existing;
        }
        // Разные изделия захватывают разные product-row. Блокируем и сам оригинал, чтобы
        // первая привязка непривязанной загрузки не разошлась между двумя изделиями.
        const reserved = await photos.updateOne(original, { $inc: { __v: 1 } }, { session });
        if (!reserved.matchedCount) throw new BadRequestException('Оригинал рисунка недоступен');
        const own = await this.model.exists({ productId, photoId }).setOptions({ includeSoftDeleted: true }).session(session).exec();
        if (!own && await this.model.exists({ productId: { $ne: productId }, photoId }).setOptions({ includeSoftDeleted: true }).session(session).exec()) {
          throw new BadRequestException('Рисунок принадлежит другому изделию');
        }
        return (await this.model.create([data], { session }))[0];
      });
    }
    if (guardedKind(purpose, dto.kind)) return this.passportWrite(productId, async session => (await this.model.create([data], { session }))[0]);
    return this.model.create(data);
  }

  /** Без `purpose` — витрина и записи без поля (как до purpose); `passport` / `drawing` — своё назначение. */
  async findByProduct(productId: string, purpose?: string): Promise<ProductPhotoDocument[]> {
    const filter = purposeFilter(purpose);
    return this.model
      .find({ productId: new Types.ObjectId(productId), deletedAt: null, ...filter })
      .populate('photoId')
      .sort({ isMain: -1, sortOrder: 1, createdAt: 1 })
      .exec();
  }

  /** Правка подписи, порядка, вида рисунка; вид — только у фото «для паспорта». */
  async patch(id: string, body: { caption?: string; isMain?: boolean; sortOrder?: number; kind?: string }): Promise<ProductPhotoDocument> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException(`ProductPhoto ${id} not found`);
    const cur = await this.model.findOne({ _id: id, deletedAt: null }).exec();
    if (!cur) throw new NotFoundException(`ProductPhoto ${id} not found`);
    if (body.kind !== undefined) checkPurposeKind(cur.purpose ?? 'showcase', body.kind);
    const set: Record<string, unknown> = {};
    for (const k of ['caption', 'sortOrder', 'kind'] as const) if (body[k] !== undefined) set[k] = body[k];
    if (body.isMain !== undefined) {
      if (body.isMain && isShowcase(cur)) await this.model.updateMany({ productId: cur.productId, ...purposeFilter() }, { $set: { isMain: false } }).exec();
      set.isMain = isShowcase(cur) ? body.isMain : false;
    }
    if (guardedKind(cur.purpose, cur.kind) || guardedKind(cur.purpose, body.kind)) {
      await this.passportWrite(cur.productId, async session => {
        const fresh = await this.model.findOne({ _id: id, deletedAt: null }).session(session).exec();
        if (!fresh || String(fresh.productId) !== String(cur.productId) || fresh.kind !== cur.kind || fresh.purpose !== cur.purpose) throw new NotFoundException('Связь рисунка изменилась — перечитайте изделие');
        if (body.kind === 'module' && fresh.kind !== 'module') {
          if (!fresh.photoId || fresh.url) throw new BadRequestException('Выберите оригинал рисунка для модуля');
          if (await this.model.exists({
            _id: { $ne: fresh._id }, productId: fresh.productId, photoId: fresh.photoId, purpose: 'passport', kind: 'module', deletedAt: null,
          }).session(session).exec()) throw new ConflictException('Этот рисунок уже доступен для модулей изделия');
        }
        await this.model.updateOne({ _id: id }, { $set: set }, { session }).exec();
      });
    } else {
      // Связь могла стать модулем после чтения. Устаревший запрос не пишет в обход захвата изделия.
      const saved = await this.model.updateOne({
        _id: id, deletedAt: null, purpose: cur.purpose ?? null, kind: cur.kind ?? null,
      }, { $set: set }).exec();
      if (!saved.matchedCount) throw new NotFoundException('Связь рисунка изменилась — перечитайте изделие');
    }
    return (await this.model.findById(id).exec())!;
  }

  /** Мягкое удаление (файл остаётся: на него могут ссылаться выпущенные паспорта). */
  async remove(id: string): Promise<void> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException(`ProductPhoto ${id} not found`);
    const current = await this.model.findOne({ _id: id, deletedAt: null }).exec();
    if (!current) return;
    const filter = { _id: id, deletedAt: null, purpose: current.purpose ?? null, kind: current.kind ?? null };
    const unlink = async (session?: ClientSession) => {
      const saved = await this.model.updateOne(filter, { $set: { deletedAt: new Date() } }, { session }).exec();
      if (!saved.matchedCount && await this.model.exists({ _id: id, deletedAt: null }).session(session ?? null).exec()) {
        throw new NotFoundException('Связь рисунка изменилась — перечитайте изделие');
      }
    };
    if (guardedKind(current.purpose, current.kind)) {
      await this.passportWrite(current.productId, unlink);
      return;
    }
    await unlink();
  }
}
