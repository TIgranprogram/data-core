import { RepairOriginalFilenameDto, isFilenameEncodingRepair } from './repair-filename.dto';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { join, posix, resolve } from 'path';
import { safeUploadPath } from '../../common/uploads/safe-path';
import sharp from 'sharp';
import { shrinkInPlace } from './image-shrink';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Photo, PhotoDocument, PhotoFrame } from './photo.schema';
import { decodeMulterOriginalName, drawingExt, drawingSignatureOk, IMAGE_UPLOAD_MAX_BYTES, PDF_MIME, PDF_UPLOAD_MAX_BYTES } from './image-upload.options';
import { buildRotatedCopy } from './image-orientation';
import { uploadSubdir } from '../../common/uploads/upload-folder';
import { PHOTO_INTAKE_URL_PREFIX } from './photo-intake.storage';

/** Потолок площади рисунка при загрузке (пикселей). */
const MAX_PIXELS = 100_000_000;

function uploadDir(): string {
  return process.env.UPLOAD_DIR ?? './uploads';
}

/** Со старой ссылки с повторным «/» или «./» можно попасть в тот же защищённый файл. */
const deletionStorageUrls = (urls: string[]) => [...new Set(urls.flatMap((url) =>
  safeUploadPath(url) ? [url, posix.normalize(url)] : [url]))];

export interface CreatePhotoDto {
  storageUrl: string;
  originalFilename?: string;
  variant?: 'original' | 'full' | 'medium' | 'thumb';
  mimeType?: string;
  sizeBytes?: number;
  widthPx?: number;
  heightPx?: number;
  alt?: string;
  parentPhotoId?: string;
  frame?: Partial<PhotoFrame>;
}

/** Только кадр — PATCH /photos/:id/frame без перезагрузки файла. */
export interface UpdatePhotoFrameDto {
  frame: Partial<PhotoFrame>;
}

export interface UploadedPhotoFile {
  filename: string;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface PhotoVariantSummary {
  _id: string;
  storageUrl: string;
  variant: 'thumb' | 'medium';
  mimeType?: string;
  sizeBytes?: number;
  widthPx?: number;
  heightPx?: number;
}

export interface PhotoUploadResult {
  original: PhotoDocument;
  thumb?: PhotoVariantSummary;
  /** Средний вариант для крупного показа (webp, длинная сторона ≤ 1000 px); сбой не фатален. */
  medium?: PhotoVariantSummary;
  /** Повёрнутая по EXIF копия (только если у оригинала Orientation ≠ 1). */
  full?: Omit<PhotoVariantSummary, 'variant'> & { variant: 'full' };
}

@Injectable()
export class PhotosService {
  private readonly logger = new Logger(PhotosService.name);

  constructor(
    @InjectModel(Photo.name) private readonly model: Model<PhotoDocument>,
  ) {}

  async create(dto: CreatePhotoDto): Promise<PhotoDocument> {
    if (typeof dto.storageUrl === 'string' && dto.storageUrl.toLowerCase().startsWith(PHOTO_INTAKE_URL_PREFIX)) {
      throw new BadRequestException('Ссылку оригинала создаёт загрузчик документов');
    }
    return this.model.create({
      ...dto,
      // Поля резервирования не принимаются через legacy JSON-маршрут.
      intakeUid: undefined,
      intakeAccount: undefined,
      parentPhotoId: dto.parentPhotoId ? new Types.ObjectId(dto.parentPhotoId) : undefined,
    });
  }

  /** CAS меняет только испорченное имя: идентификатор и физический файл неизменны. */
  async repairOriginalFilename(id: string, dto: RepairOriginalFilenameDto) {
    if (!isFilenameEncodingRepair(dto.expectedOriginalFilename, dto.newOriginalFilename)) throw new BadRequestException('Допустимо только точное исправление кодировки имени');
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Файл не найден');
    const current = await this.model.findOne({ _id: id, deletedAt: null }).exec();
    if (!current) throw new NotFoundException('Файл не найден');
    if (current.originalFilename === dto.newOriginalFilename) return current;
    const saved = await this.model.findOneAndUpdate({ _id: current._id, deletedAt: null, originalFilename: dto.expectedOriginalFilename }, { $set: { originalFilename: dto.newOriginalFilename } }, { new: true }).exec();
    if (!saved) throw new ConflictException('Имя файла изменилось — перечитайте запись');
    return saved;
  }

  /**
   * Сохранить/обновить кадр показа (TZ-PHOTO-304). Частичное обновление:
   * переданные ключи мержатся поверх текущего frame (или default contain/center).
   */
  async updateFrame(id: string, dto: UpdatePhotoFrameDto): Promise<PhotoDocument> {
    const doc = await this.findById(id);
    const current = doc.frame ?? { fit: 'contain' as const, posX: 50, posY: 50 };
    doc.frame = { ...current, ...dto.frame };
    await doc.save();
    return doc;
  }

  /** Р4 (C112): битый файл или рисунок с неподъёмным числом пикселей отклоняется при загрузке, а не при выпуске паспорта. */
  private async assertReadable(path: string): Promise<void> {
    let reason = '';
    try {
      const meta = await sharp(path).metadata();
      if (!meta.width || !meta.height) reason = 'Рисунок не читается: файл повреждён. Загрузите другой файл';
      else if (meta.width * meta.height > MAX_PIXELS) reason = 'Рисунок слишком большой по размеру в пикселях (более 100 мегапикселей). Уменьшите его и загрузите снова';
    } catch {
      reason = 'Рисунок не читается: файл повреждён или это не картинка. Загрузите другой файл';
    }
    if (reason) {
      await fs.unlink(path).catch(() => undefined);
      throw new BadRequestException(reason);
    }
  }

  /**
   * Persist the uploaded original first, then generate a separate list thumb.
   * A sharp failure is deliberately non-fatal: the original remains usable.
   */
  async upload(file: UploadedPhotoFile, folder?: string): Promise<PhotoUploadResult> {
    const originalFilename = decodeMulterOriginalName(file.originalname);
    // новые файлы — в uploads/<назначение>/<ГГГГ-ММ>/; multer кладёт в корень — переносим туда (старые не трогаем)
    const dir = uploadSubdir(folder);
    const flat = join(uploadDir(), file.filename);
    await fs.mkdir(join(uploadDir(), dir), { recursive: true });
    await fs.rename(flat, join(uploadDir(), dir, file.filename)).catch(() => undefined); // нет файла (sheet-catalog пишет сам) — пропуск
    file = { ...file, filename: `${dir}/${file.filename}` };
    const originalPath = join(uploadDir(), file.filename);
    const dExt = folder === 'drawing' ? drawingExt(originalFilename) : undefined;
    if (dExt) return this.uploadDrawing(file, originalPath, originalFilename, dExt);
    if (file.mimetype === PDF_MIME && file.size > PDF_UPLOAD_MAX_BYTES) {
      await fs.unlink(originalPath).catch(() => undefined);
      throw new BadRequestException('PDF больше 20 МБ');
    }
    if (file.mimetype === PDF_MIME) return this.uploadPdf(file, originalPath, originalFilename);
    if (file.size > IMAGE_UPLOAD_MAX_BYTES) {
      await fs.unlink(originalPath).catch(() => undefined);
      throw new BadRequestException('Картинка больше 10 МБ');
    }
    await this.assertReadable(originalPath);
    // тяжёлое фото (> 2560 px или > 3 МБ) облегчаем на месте — дальше его тянут карточки, галереи и PDF
    const shrunk = await shrinkInPlace(originalPath, file.mimetype, file.size);
    const original = await this.create({
      storageUrl: `/uploads/${file.filename}`,
      originalFilename,
      mimeType: file.mimetype,
      sizeBytes: shrunk ?? file.size,
      variant: 'original',
    });
    const thumbFilename = `${dir}/${randomUUID()}.webp`;
    const thumbPath = join(uploadDir(), thumbFilename);

    // Повёрнутая копия — отдельный файл; сбой не фатален, оригинал остаётся.
    let full: PhotoUploadResult['full'];
    let fullFilePath: string | undefined;
    try {
      const { rotated } = await buildRotatedCopy(originalPath);
      if (rotated) {
        const fullFilename = `${dir}/${randomUUID()}-full.${rotated.ext}`;
        fullFilePath = join(uploadDir(), fullFilename);
        await fs.writeFile(fullFilePath, rotated.data);
        const doc = await this.create({
          storageUrl: `/uploads/${fullFilename}`,
          originalFilename,
          variant: 'full',
          mimeType: `image/${rotated.format}`,
          sizeBytes: rotated.data.length,
          widthPx: rotated.width,
          heightPx: rotated.height,
          parentPhotoId: original._id.toString(),
        });
        full = { ...this.toThumbSummary(doc), variant: 'full' };
      }
    } catch (error) {
      this.logger.warn(`Failed to rotate ${file.filename}: ${(error as Error).message}`);
      if (fullFilePath) await fs.unlink(fullFilePath).catch(() => undefined);
    }

    try {
      const output = await sharp(originalPath)
        .rotate()
        .resize({
          width: 320,
          height: 320,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 80 })
        .toFile(thumbPath);
      const thumb = await this.create({
        storageUrl: `/uploads/${thumbFilename}`,
        originalFilename,
        variant: 'thumb',
        mimeType: 'image/webp',
        sizeBytes: output.size,
        widthPx: output.width,
        heightPx: output.height,
        parentPhotoId: original._id.toString(),
      });
      const medium = await this.makeMedium(originalPath, originalFilename, original._id.toString(), dir);

      return { original, thumb: this.toThumbSummary(thumb), ...(medium ? { medium } : {}), ...(full ? { full } : {}) };
    } catch (error) {
      this.logger.warn(
        `Failed to generate thumb for ${file.filename}: ${(error as Error).message}`,
      );
      try {
        await fs.unlink(thumbPath);
      } catch {
        // No partial thumb is expected when sharp fails, but cleanup is best effort.
      }
      return { original, ...(full ? { full } : {}) };
    }
  }

  /** Средний вариант (webp ≤ 1000 px, качество как у thumb); сбой не мешает загрузке — клиент возьмёт оригинал. */
  private async makeMedium(originalPath: string, originalFilename: string, parentId: string, dir: string): Promise<PhotoVariantSummary | undefined> {
    const filename = `${dir}/${randomUUID()}-medium.webp`;
    const path = join(uploadDir(), filename);
    try {
      const output = await sharp(originalPath).rotate().resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(path);
      const doc = await this.create({
        storageUrl: `/uploads/${filename}`, originalFilename, variant: 'medium', mimeType: 'image/webp',
        sizeBytes: output.size, widthPx: output.width, heightPx: output.height, parentPhotoId: parentId,
      });
      return { ...this.toThumbSummary(doc), variant: 'medium' };
    } catch (error) {
      this.logger.warn(`Failed to generate medium for ${originalFilename}: ${(error as Error).message}`);
      await fs.unlink(path).catch(() => undefined);
      return undefined;
    }
  }

  /** PDF: без миниатюры и обработки; проверяем сигнатуру %PDF- (тип от клиента не доверяем). */
  /** Чертёж: без вариантов; расширение и сигнатура должны совпасть, иначе файл удаляется и 400. */
  private async uploadDrawing(file: UploadedPhotoFile, path: string, originalFilename: string, ext: string): Promise<PhotoUploadResult> {
    const fh = await fs.open(path, 'r');
    const buf = Buffer.alloc(64);
    let n = 0;
    try {
      n = (await fh.read(buf, 0, 64, 0)).bytesRead;
    } finally {
      await fh.close();
    }
    if (!drawingSignatureOk(ext, buf.subarray(0, n))) {
      await fs.unlink(path).catch(() => undefined);
      throw new BadRequestException(`Файл не похож на ${ext.slice(1).toUpperCase()}: содержимое не совпадает с расширением`);
    }
    const original = await this.create({
      storageUrl: `/uploads/${file.filename}`,
      originalFilename,
      mimeType: file.mimetype || 'application/octet-stream',
      sizeBytes: file.size,
      variant: 'original',
    });
    return { original };
  }

  private async uploadPdf(file: UploadedPhotoFile, path: string, originalFilename: string): Promise<PhotoUploadResult> {
    const fh = await fs.open(path, 'r');
    const buf = Buffer.alloc(5);
    try {
      await fh.read(buf, 0, 5, 0);
    } finally {
      await fh.close();
    }
    if (buf.toString('latin1') !== '%PDF-') {
      await fs.unlink(path).catch(() => undefined);
      throw new BadRequestException('Это не PDF');
    }
    const original = await this.create({
      storageUrl: `/uploads/${file.filename}`,
      originalFilename,
      mimeType: PDF_MIME,
      sizeBytes: file.size,
      variant: 'original',
    });
    return { original };
  }

  private toThumbSummary(photo: PhotoDocument): PhotoVariantSummary {
    return {
      _id: photo._id.toString(),
      storageUrl: photo.storageUrl,
      variant: 'thumb',
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
      widthPx: photo.widthPx,
      heightPx: photo.heightPx,
    };
  }

  async findAll(): Promise<PhotoDocument[]> {
    return this.model.find().sort({ createdAt: -1 }).exec();
  }

  async findById(id: string): Promise<PhotoDocument> {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException(`Photo ${id} not found`);
    const doc = await this.model.findById(id).exec();
    if (!doc) throw new NotFoundException(`Photo ${id} not found`);
    return doc;
  }

  async findByIds(ids: string[]): Promise<PhotoDocument[]> {
    return this.model
      .find({ _id: { $in: ids.map((i) => new Types.ObjectId(i)) } })
      .exec();
  }

  /** Юридические оригиналы и файлы счетов не удаляются вместе с произвольным фото. Читаем и корзину. */
  private async assertNoDocumentReferences(doc: PhotoDocument, variants: PhotoDocument[]) {
    const db=this.model.db.db!;
    const urls=deletionStorageUrls([doc.storageUrl,...variants.map(v=>v.storageUrl)]);
    const aliases=await db.collection('photos').find({storageUrl:{$in:urls}},{projection:{_id:1,sourceProtected:1}}).toArray();
    if(aliases.some(p=>p.sourceProtected===true))throw new ConflictException('Файл защищён как источник — удаление запрещено');
    const values=[doc._id,doc.parentPhotoId,doc.linkedPhotoId,...variants.map(v=>v._id),...aliases.map(p=>p._id)].filter(Boolean);
    const ids=[...new Set(values.map(String))].filter(Types.ObjectId.isValid).map(id=>new Types.ObjectId(id));
    for(const name of ['salesorders','commercialoffers']){
      const used=await db.collection(name).findOne({$or:[{'legal.documents.fileId':{$in:ids}},{'legalHistory.legal.documents.fileId':{$in:ids}},...(name==='commercialoffers'?[{'versions.snapshot.legal.documents.fileId':{$in:ids}}]:[])]},{projection:{_id:1}});
      if(used)throw new ConflictException('Файл сохранён в истории договора или КП — удаление запрещено');
    }
    if(await db.collection('supplyinvoices').findOne({fileIds:{$in:ids}},{projection:{_id:1}}))throw new ConflictException('Файл приложен к счёту поставщика — удаление запрещено');
  }

  private async claimSourceDeletion(doc:PhotoDocument,variants:PhotoDocument[]){
    const urls=deletionStorageUrls([doc.storageUrl,...variants.map(v=>v.storageUrl)]);
    const aliases=await this.model.db.db!.collection('photos').find({storageUrl:{$in:urls}},{projection:{_id:1}}).toArray();
    const ids=[...new Set([doc._id,...variants.map(v=>v._id),...aliases.map(p=>p._id)].filter(Boolean).map(String))].filter(Types.ObjectId.isValid).map(id=>new Types.ObjectId(id));
    const token=randomUUID();
    const result=await this.model.updateMany({_id:{$in:ids},deletedAt:null,sourceProtected:{$ne:true},sourceDeleting:{$ne:true}},{$set:{sourceDeleting:true,sourceDeleteClaim:token}}).exec();
    const rollback=()=>this.model.updateMany({sourceDeleteClaim:token},{$unset:{sourceDeleting:'',sourceDeleteClaim:''}}).exec();
    if(result.modifiedCount!==ids.length){await rollback();throw new ConflictException('Файл защищён как источник или уже удаляется — удаление запрещено');}
    return rollback;
  }

  async remove(id: string): Promise<void> {
    const doc = await this.findById(id);
    // варианты фото (миниатюра, повёрнутая копия) — отдельные записи со ссылкой parentPhotoId: удаляются вместе (М9)
    const variants = await this.model.find({ parentPhotoId: doc._id }).exec();
    const rollback=await this.claimSourceDeletion(doc,variants);
    try{await this.assertNoDocumentReferences(doc,variants);}catch(e){await rollback();throw e;}
    for (const v of variants) await v.deleteOne();
    await doc.deleteOne();
    // Файлы — по возможности: нет файла или прав — предупреждение, запрос не падает (истина — запись в базе).
    // Ссылка не в папку загрузок — файл не трогаем (М1). Остатки без ссылок покажет scripts/orphan-uploads.js.
    for (const url of [doc.storageUrl, ...variants.map((v) => v.storageUrl)]) {
      const filePath = safeUploadPath(url, resolve(uploadDir()));
      if (!filePath) continue;
      try {
        await fs.unlink(filePath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ENOENT') {
          this.logger.warn(
            `Failed to unlink ${filePath}: ${(err as Error).message}`,
          );
        }
      }
    }
  }
}
