import { Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { HA_BACKGROUND_GATE, type HaBackgroundGate } from '../ha-background-gate';
import { RoleCounterpartyService } from '../../modules/role-counterparty/role-counterparty.service';

const DEFAULT_COUNTERPARTY_ROLES = [
  { slug: 'customer',     name: 'Customer',     description: 'Покупатель', isSystem: true },
  { slug: 'supplier',     name: 'Supplier',     description: 'Поставщик',  isSystem: true },
  { slug: 'contractor',   name: 'Contractor',   description: 'Подрядчик',  isSystem: true },
  { slug: 'manufacturer', name: 'Manufacturer', description: 'Производитель', isSystem: true },
];

@Injectable()
export class CounterpartyRolesSeed implements OnApplicationBootstrap {
  private readonly logger = new Logger(CounterpartyRolesSeed.name);

  constructor(private readonly roles: RoleCounterpartyService, @Inject(HA_BACKGROUND_GATE) private readonly ha: HaBackgroundGate) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.ha.runStartup('CounterpartyRolesSeed', async () => {
      for (const r of DEFAULT_COUNTERPARTY_ROLES) {
        const exists = await this.roles.findBySlug(r.slug);
        if (exists) continue;
        try {
          if (this.ha.isReadOnly()) return;
          await this.roles.create({ ...r, isActive: true });
          this.logger.log(`CounterpartyRole seeded: ${r.slug}`);
        } catch (err) {
          this.logger.warn(`Could not seed CounterpartyRole ${r.slug}: ${(err as Error).message}`);
        }
      }
    });
  }
}
