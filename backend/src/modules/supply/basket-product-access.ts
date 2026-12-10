import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { openSectionsFor, sectionOpen } from '../../common/app-sections';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';

export const canReadBasketProduct = (user: AuthenticatedUser | undefined) => sectionOpen(openSectionsFor(user), 'products');

export function assertBasketProductAccess(user: AuthenticatedUser | undefined) {
  if (!canReadBasketProduct(user)) throw new ForbiddenException('Для корзин изделий нужен доступ к разделу «Продукция»');
}

@Injectable()
export class BasketProductAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    assertBasketProductAccess(context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user);
    return true;
  }
}
