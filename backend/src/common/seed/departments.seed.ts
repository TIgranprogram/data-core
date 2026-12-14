import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { HA_BACKGROUND_GATE, type HaBackgroundGate } from '../ha-background-gate';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

/** Справочник «Отделы» (кому выдаём со склада; дальше — связь с видами работ и производством). */
export const DEPARTMENTS_DICT = 'departments';
export const SEED_DEPARTMENTS = ['Сварочный отдел', 'Деревянный отдел', 'Малярный отдел'];

/**
 * Заполняется один раз — только если в справочнике нет ни одной строки (даже удалённой):
 * что убрали или поправили в «Справочниках», обратно не возвращается.
 */
@Injectable()
export class DepartmentsSeed implements OnApplicationBootstrap {
  private readonly logger = new Logger(DepartmentsSeed.name);

  constructor(@InjectConnection() private readonly connection: Connection, @Inject(HA_BACKGROUND_GATE) private readonly ha: HaBackgroundGate) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ha.runStartup('DepartmentsSeed', async () => {
      try {
        const coll = this.connection.db!.collection('dict_values');
        if (await coll.countDocuments({ dict: DEPARTMENTS_DICT }, { limit: 1 })) return;
        const now = new Date();
        if (this.ha.isReadOnly()) return;
        await coll.insertMany(SEED_DEPARTMENTS.map((name) => ({ dict: DEPARTMENTS_DICT, name, deletedAt: null, createdAt: now, updatedAt: now })));
        this.logger.log(`Отделы: добавлено ${SEED_DEPARTMENTS.length}`);
      } catch (err) {
        this.logger.warn(`Не удалось заполнить отделы: ${(err as Error).message}`);
      }
    });
  }
}
