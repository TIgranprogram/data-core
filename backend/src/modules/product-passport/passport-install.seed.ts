import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { HA_BACKGROUND_GATE, localBackgroundGate, type HaBackgroundGate } from '../../common/ha-background-gate';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

@Injectable()
export class PassportInstallSeed implements OnApplicationBootstrap {
  constructor(@InjectConnection() private readonly connection: Connection, @Inject(HA_BACKGROUND_GATE) private readonly ha: HaBackgroundGate = localBackgroundGate) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ha.runStartup('PassportInstallSeed', async () => {
      const values = this.connection.collection('dict_values');
      const key = { dict: 'passportInstall', code: 'BOLTED' };
      // Сохраняем пользовательскую запись с любым ID, включая отключённую или удалённую.
      if (await values.findOne(key, { projection: { _id: 1 } })) return;
      const now = new Date();
      // Общий ID исключает дубли при одновременном запуске нескольких экземпляров.
      if (this.ha.isReadOnly()) return;
      await values.updateOne({ _id: new Types.ObjectId('6b09365a4db017142fd238a4'), ...key }, {
        $setOnInsert: {
          name: 'Болтовое соединение', requiredImages: 'mounting', traits: 'bolts',
          montage: 'Выполнить болтовое соединение по схеме монтажа изделия.',
          categories: '', createdAt: now, updatedAt: now, deletedAt: null,
        },
      }, { upsert: true });
    });
  }
}
