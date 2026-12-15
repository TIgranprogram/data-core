import { canReadBasketProduct } from './basket-product-access';
import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { getAuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { AUTHORIZE_IDEMPOTENCY_REPLAY } from '../../common/idempotency/idempotency.interceptor';
import { canCreateRequestCart, canSeeMoney } from '../../common/roles-hierarchy';
import { stockScopeFor } from '../../common/stock-scope';
import { invoiceFieldScope } from './invoice-extra-fields';
import { SupplyInvoiceService } from './supply-invoice.service';

@Injectable()
export class SupplyDraftBasketReplayGuard implements CanActivate {
  constructor(private readonly invoices: SupplyInvoiceService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request<{ id: string }> & {
      [AUTHORIZE_IDEMPOTENCY_REPLAY]?: (cached: Record<string, unknown>) => Promise<void>;
    }>();
    const actor = getAuthenticatedUser(context);
    req[AUTHORIZE_IDEMPOTENCY_REPLAY] = async cached => {
      if (!canSeeMoney(actor)) throw new ForbiddenException('Для изменения состава счёта нужен доступ к деньгам');
      if (Array.isArray(req.body?.items) && req.body.items.length && !canCreateRequestCart(actor)) {
        throw new ForbiddenException('Для роли выключено создание заявок из каталога');
      }
      await this.invoices.assertDraftBasketReplayVisible(req.params.id, stockScopeFor(actor), invoiceFieldScope(actor), actor.organizationId, cached);
    };
    return true;
  }
}

@Injectable()
export class SupplyDraftMergeReplayGuard implements CanActivate {
  constructor(private readonly invoices: SupplyInvoiceService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & {
      [AUTHORIZE_IDEMPOTENCY_REPLAY]?: (cached: Record<string, unknown>) => Promise<void>;
    }>();
    if (req.body?.mode !== 'basketDraft') return true;
    const actor = getAuthenticatedUser(context);
    req[AUTHORIZE_IDEMPOTENCY_REPLAY] = cached => {
      if (!actor.id || !canSeeMoney(actor)) throw new ForbiddenException('Для объединения черновиков нужен доступ к деньгам');
      return this.invoices.assertBasketDraftMergeReplayVisible(String(req.body.targetId ?? '').toLowerCase(), {
        actorId: actor.id, scope: stockScopeFor(actor), organizationId: actor.organizationId,
        fieldScope: invoiceFieldScope(actor), showProduct: canReadBasketProduct(actor),
      }, cached);
    };
    return true;
  }
}
