import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { READ_ONLY_MESSAGE, RETRY_AFTER_SEC, blockedWhenReadOnly, isOverviewPath, isSwitchPath, routePath } from './switch.rules';
import { SwitchService } from './switch.service';

/**
 * Бизнес-запись разрешена на подтверждённом главном в обычном режиме. Чтение и вход работают.
 * Без HA_SELF — ничего не проверяет (кроме 404 на /control/switch/*: механизм выключен; обзор GET /control/switch и /ping отвечают).
 * Решает по памяти (кэш обновляет таймер сервиса), к базе не обращается.
 */
@Injectable()
export class SwitchMiddleware implements NestMiddleware {
  constructor(private readonly sw: SwitchService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (!this.sw.enabled) {
      const p = routePath(req.originalUrl || req.url);
      if (isSwitchPath(p) && !isOverviewPath(req.method, p)) {
        res.status(404).json({ statusCode: 404, message: 'Not Found' });
        return;
      }
      return next();
    }
    const block = this.sw.writeBlock();
    if (!block || !blockedWhenReadOnly(req.method, routePath(req.originalUrl || req.url))) return next();
    if (block === 'standby') {
      res.status(409).json({
        statusCode: 409,
        code: 'STANDBY_READ_ONLY',
        message: 'Это запасной сервер, запись здесь недоступна. Откройте приложение через https://kppdf-crm.ru/db/app/.',
      });
      return;
    }
    const message = block === 'switching' ? READ_ONLY_MESSAGE : 'Роль сервера не подтверждена. Запись пока недоступна.';
    res.setHeader('Retry-After', String(RETRY_AFTER_SEC));
    res.status(503).json({ statusCode: 503, code: 'READ_ONLY', message, retryAfter: RETRY_AFTER_SEC });
  }
}
