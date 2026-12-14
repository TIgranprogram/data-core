import { Global, Module } from '@nestjs/common';
import { HA_BACKGROUND_GATE } from '../../../common/ha-background-gate';
import { SwitchService } from './switch.service';

@Global()
@Module({
  providers: [SwitchService, { provide: HA_BACKGROUND_GATE, useExisting: SwitchService }],
  exports: [SwitchService, HA_BACKGROUND_GATE],
})
export class SwitchModule {}
