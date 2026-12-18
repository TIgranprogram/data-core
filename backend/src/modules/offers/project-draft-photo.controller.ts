import { BadRequestException, Controller, ForbiddenException, Get, Header, NotFoundException, Param, Query, StreamableFile } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiQuery, ApiTags } from '@nestjs/swagger';
import { Types, type Connection } from 'mongoose';
import sharp from 'sharp';
import { AppSection } from '../../common/decorators/app-section.decorator';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { oid } from '../../common/list-query';
import { readProjectFile, type ProjectFile } from './project-files';

@ApiTags('Продукция')
@AppSection('products')
@Roles('admin', 'director', 'manager', 'user')
@Controller('showcase')
export class ProjectDraftPhotoController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  // Каталог получает только фото конкретного изделия, без доступа к архиву и другим строкам КП.
  @Get(':id/draft-photo')
  @Header('Cache-Control', 'private, no-store')
  @ApiQuery({ name: 'thumb', required: false })
  async photo(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Query('thumb') thumb?: string) {
    if (user.organizationId) throw new ForbiddenException('Фото общего проекта недоступно при ограничении по фирме');
    if (thumb !== undefined && thumb !== '1') throw new BadRequestException('Укажите thumb=1 для миниатюры');
    const db = this.connection.db!;
    const product = await db.collection('products').findOne({
      _id: oid(id, 'изделия'), deletedAt: null, status: { $ne: 'archived' }, draftIdentity: { $type: 'string' },
    }, { projection: { draftOrigin: 1 } });
    const origin = product?.draftOrigin;
    const missing = () => new NotFoundException('Фото изделия не найдено');
    if (!(origin?.projectId instanceof Types.ObjectId) || typeof origin.sourceKey !== 'string') throw missing();
    const row = await db.collection<{ lines: { sourceKey: string; image?: ProjectFile }[] }>('offerprojects')
      .findOne({ _id: origin.projectId, scope: '', 'lines.sourceKey': origin.sourceKey }, { projection: { 'lines.$': 1 } });
    const image = row?.lines[0]?.image;
    if (!image) throw missing();
    const bytes = await readProjectFile(db, image);
    const jpeg = thumb ? await sharp(bytes).resize(200, 200, { fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer() : bytes;
    return new StreamableFile(jpeg, { type: 'image/jpeg', length: jpeg.length });
  }
}
