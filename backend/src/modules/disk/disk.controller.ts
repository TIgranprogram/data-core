import { Controller, Get, Injectable, MiddlewareConsumer, Module, NestModule, Query } from '@nestjs/common';
import { SecurityMiddleware, SecurityService } from './security';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiForbiddenResponse, ApiOkResponse, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { securityReportSchema } from './security-openapi';
import { promises as fs } from 'fs';
import type { Connection } from 'mongoose';
import path from 'path';
import { AuditModule } from '../audit/audit.module';
import { Roles } from '../../common/decorators/roles.decorator';
import { attachmentsWarning, diskState, type DiskSnapshot } from './disk-usage';
import { dirSize, exists } from './disk-fs';
import { backupStamps } from './backups';
import { BackupsController } from './backups.controller';
import { BundleController } from './bundle.controller';
import { IntegrityService } from './integrity';
import { OffsiteService } from './offsite';
import { OffsiteController } from './offsite.controller';
import { slowSummary } from '../../common/interceptors/slow-request.interceptor';

/**
 * Место на диске сервера (TASKS ДИ.1). Том с данными (`DATA_DIR` VM) смонтирован в контейнер только для чтения
 * в `HOST_DATA_DIR` (по умолч. /host-data, docker-compose.prod.yml); нет монтирования — смотрим том папки uploads.
 * Размер Mongo — из dbStats (файлы базы контейнеру не читаемы), uploads и backups — обходом папок.
 * Раз в день пишет снимок в `disk_usage_history` — из него прогноз «на сколько хватит».
 */
@Injectable()
export class DiskService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** Тяжёлые части (обход папок, dbStats) — не чаще раза в час, между расчётами из памяти (раньше запрос шёл ~10 с). */
  private heavy?: { at: number; key: string; parts: Record<string, number | null> };
  private static readonly HEAVY_TTL_MS = 3600_000;

  private heavyRun?: Promise<Record<string, number | null>>;
  /** Обход папок после запуска шёл > 20 с — клиент обрывал запрос (ошибки «Медленно: products», 2026-10-31).
   *  Теперь ответ не ждёт обхода: старое значение (или null) сразу, пересчёт в фоне. */
  private heavyParts(mounted: boolean, host: string, uploadsDir: string): Record<string, number | null> {
    const key = `${mounted}:${host}`;
    const fresh = this.heavy && this.heavy.key === key && Date.now() - this.heavy.at < DiskService.HEAVY_TTL_MS;
    if (!fresh && !this.heavyRun) {
      this.heavyRun = this.computeHeavy(mounted, host, uploadsDir, key).catch(() => ({})).finally(() => { this.heavyRun = undefined; });
    }
    return this.heavy && this.heavy.key === key ? this.heavy.parts
      : { mongoBytes: null, uploadsBytes: null, uploadsFiles: null, attachmentsBytes: null, attachmentsFiles: null, backupsBytes: null, backupCount: null };
  }

  private async computeHeavy(mounted: boolean, host: string, uploadsDir: string, key: string) {
    const upRoot = mounted ? path.join(host, 'uploads') : uploadsDir;
    const [db, uploads, attachments, backups] = await Promise.all([
      this.connection.db!.stats().catch(() => null),
      dirSize(upRoot),
      dirSize(path.join(upRoot, 'attachments')),
      mounted ? dirSize(path.join(host, 'backups')) : Promise.resolve(null),
    ]);
    let backupCount: number | null = null;
    if (mounted) backupCount = backupStamps(await fs.readdir(path.join(host, 'backups')).catch(() => [] as string[])).size;
    const parts = {
      mongoBytes: db ? Number(db.storageSize ?? 0) + Number(db.indexSize ?? 0) : null,
      uploadsBytes: uploads.bytes, uploadsFiles: uploads.files,
      attachmentsBytes: attachments.bytes, attachmentsFiles: attachments.files,
      backupsBytes: backups?.bytes ?? null, backupCount,
    };
    this.heavy = { at: Date.now(), key, parts };
    return parts;
  }

  async usage() {
    const host = process.env.HOST_DATA_DIR || '/host-data';
    const mounted = await exists(host);
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    const root = mounted ? host : (await exists(uploadsDir)) ? uploadsDir : process.cwd();
    const st = await fs.statfs(root);
    const total = st.blocks * st.bsize, free = st.bavail * st.bsize;
    const today = new Date().toISOString().slice(0, 10);
    const hist = this.connection.db!.collection<DiskSnapshot & { _id: string }>('disk_usage_history');
    const history = await hist.find({}, { projection: { _id: 0 } }).sort({ date: -1 }).limit(60).toArray();
    const state = diskState(total, free, history, today);
    await hist.updateOne({ _id: today }, { $set: { date: today, usedBytes: state.usedBytes, totalBytes: total } }, { upsert: true });
    const parts = this.heavyParts(mounted, host, uploadsDir);
    return {
      ...state,
      volume: mounted ? 'данные сервера (DATA_DIR)' : 'папка приложения (том с данными не подключён)',
      parts,
      attachmentsWarning: attachmentsWarning(parts.attachmentsBytes ?? null, total, free),
      checkedAt: new Date(),
    };
  }
}

/** GET /api/health/disk — только администратор и директор (ДИ.1). */
@ApiTags('Сервер')
@Controller('health')
export class DiskController {
  constructor(private readonly disk: DiskService, private readonly integrity: IntegrityService, private readonly security: SecurityService) {}

  /** БЗ-19: GET /api/health/security?days=1 — адреса с множеством 401/403/404 и неудачных входов (days 1–30). */
  @Get('security')
  @Roles('admin')
  @ApiQuery({ name: 'days', required: false, schema: { type: 'integer', minimum: 1, maximum: 30, default: 1 } })
  @ApiOkResponse({ description: 'Объём и отказы API по UTC, с указанием охвата', schema: securityReportSchema })
  @ApiUnauthorizedResponse({ description: 'Требуется вход' })
  @ApiForbiddenResponse({ description: 'Только администратор' })
  securityTop(@Query('days') days?: string) {
    return this.security.report(Math.min(30, Math.max(1, Math.trunc(Number(days)) || 1)));
  }

  /** БЗ-19: GET /api/health/visits?days=7 — входы и действия по пользователям. */
  @Get('visits')
  @Roles('admin')
  visits(@Query('days') days?: string) {
    return this.security.visits(Math.min(90, Math.max(1, Number(days) || 7)));
  }

  @Get('disk')
  @Roles('admin', 'director')
  usage() {
    return this.disk.usage();
  }

  /** А1: GET /api/health/integrity — проблемы в данных склада (только чтение); ?fresh=1 — пересчитать сейчас. */
  @Get('integrity')
  @Roles('admin', 'director')
  integrityReport(@Query('fresh') fresh?: string) {
    return this.integrity.report(fresh === '1');
  }

  /** А4: GET /api/health/slow — запросы дольше 1 с с последнего запуска, по маршрутам. */
  @Get('slow')
  @Roles('admin', 'director')
  slow() {
    return slowSummary();
  }
}

@Module({ imports: [AuditModule], controllers: [DiskController, BackupsController, BundleController, OffsiteController], providers: [DiskService, IntegrityService, OffsiteService, SecurityService], exports: [IntegrityService] })
export class DiskModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SecurityMiddleware).forRoutes('*');
  }
}
