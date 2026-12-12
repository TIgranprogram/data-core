import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { getAuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { stockScopeFor } from '../../common/stock-scope';
import { SupplyService } from './supply.service';

@Injectable()
export class SupplyReceiveAccessGuard implements CanActivate {
  constructor(private readonly supply: SupplyService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request<{ id: string }>>();
    // Интерцептор может вернуть ответ до DTO и контроллера только при наличии ключа.
    if (request.get('Idempotency-Key')) {
      await this.supply.assertReceiveAccess(request.params.id, stockScopeFor(getAuthenticatedUser(context)));
    }
    return true;
  }
}
