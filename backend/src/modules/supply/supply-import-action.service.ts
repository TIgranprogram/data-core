import { ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException, type OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import type { ClientSession, Connection } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { canSeeMoney, effectiveRoles } from '../../common/roles-hierarchy';
import { sharedFind } from '../../common/shared-collections';
import type { StockScope } from '../../common/stock-scope';
import { roundMoney } from './invoice-financials';
import type { ImportActionItemDto, ImportActionPreviewDto } from './supply-import-action.dto';
import { consequences, destination, exclusion, validateAction, type ActionOptions } from './supply-import-action.rules';
import type { ImportInvoice } from './supply-imports-match';
import { SupplyImportsService } from './supply-imports.service';
import { SupplyInvoiceService } from './supply-invoice.service';
import { SupplyService } from './supply.service';

type PlanItem = ImportActionItemDto & { excluded?: string };
type Plan = { _id: string; actor: string; createdAt: Date; options: ActionOptions; items: PlanItem[] };
type Receipt = { _id: string; actor: string; action: ActionOptions['action']; invoiceId: string; date: Date;
  ok: boolean; reason?: string; options: ActionOptions; input: ImportActionItemDto };
type Total = { companyId: string; companyName: string; currency: string; amount: number };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const denied = 'Счёт недоступен или требует сверки';
const result = (row: Receipt) => ({ id: row.invoiceId, ok: row.ok, reason: row.reason });

function assertRights(user: AuthenticatedUser) {
  if (!user?.id || user.keyScope || !effectiveRoles(user.role).includes('manager') || !canSeeMoney(user)) {
    throw new ForbiddenException('Для групповых действий нужны права менеджера и доступ к деньгам');
  }
}

@Injectable()
export class SupplyImportActionService implements OnModuleInit {
  constructor(@InjectConnection() private readonly connection: Connection,
    private readonly register: SupplyImportsService,
    private readonly invoices: SupplyInvoiceService,
    private readonly supply: SupplyService) {}

  private get plans() { return this.connection.db!.collection<Plan>('supplyimportactionplans'); }
  private get receipts() { return this.connection.db!.collection<Receipt>('supplyimportactionresults'); }

  async onModuleInit() {
    // Квитанции остаются в журнале. Временный набор доступен сутки для восстановления после обрыва.
    await this.plans.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 });
    await this.receipts.createIndex({ invoiceId: 1, date: -1 });
  }

  private async checkTarget(options: ActionOptions, user: AuthenticatedUser, session?: ClientSession) {
    if (options.action !== 'stock' && options.action !== 'direct') return;
    await this.supply.assertReceiveApi();
    if (options.action !== 'stock') return;
    const db = this.connection.db!;
    const defaults = await sharedFind(db.collection('warehouses'), 'warehouses', { isDefault: true },
      { findOptions: { session } }).limit(2).toArray();
    const [warehouse] = defaults;
    if (defaults.length !== 1 || warehouse.isActive === false || String(warehouse._id) !== options.warehouseId) {
      throw new ConflictException('Штатный приход проводится только на действующий основной склад');
    }
    const roles = warehouse.roleIds;
    if (Array.isArray(roles) && roles.length && user.role !== 'admin' && !user.isOwner) {
      const role = await db.collection('roles').findOne({ name: user.role, _id: { $in: roles } }, { session, projection: { _id: 1 } });
      if (!role) throw new ForbiddenException('Нет доступа к выбранному складу');
    }
  }

  async preview(dto: ImportActionPreviewDto, user: AuthenticatedUser, scope: StockScope | null) {
    assertRights(user);
    const options = validateAction(dto);
    await this.checkTarget(options, user);
    const invoices = await this.register.forActions(dto.items.map(item => item.id), user, scope);
    const token = randomBytes(32).toString('hex');
    const plan: Plan = { _id: digest(token), actor: user.id, createdAt: new Date(), options, items: [] };
    const totals = new Map<string, Total>();
    const items = dto.items.map(item => {
      const inv = invoices.get(item.id);
      const reason = inv ? exclusion(options, item, inv) : denied;
      plan.items.push(reason ? { ...item, excluded: reason } : item);
      if (!inv) return { id: item.id, reason };
      const { id, number, companyId, companyName, currency } = inv;
      const amount = options.action === 'payment' ? item.amount : inv.amount;
      if (!reason && amount != null) {
        const key = companyId + ':' + currency;
        const group = totals.get(key) || { companyId, companyName, currency, amount: 0 };
        group.amount = roundMoney(group.amount + amount);
        totals.set(key, group);
      }
      return { id, number, companyId, companyName, currency, amount, reason, lines: item.lines };
    });
    await this.plans.insertOne(plan);
    return { token, items, totals: [...totals.values()], consequences: consequences[dto.action] };
  }

  async confirm(token: string, user: AuthenticatedUser, scope: StockScope | null) {
    assertRights(user);
    const plan = await this.plans.findOne({ _id: digest(token), actor: user.id });
    if (!plan) throw new NotFoundException('Предпросмотр не найден. Обновите список и повторите выбор');
    const visible = await this.register.forActions(plan.items.map(item => item.id), user, scope);
    const keys = plan.items.map(item => digest(plan._id + ':' + item.id));
    const prior = await this.receipts.find({ _id: { $in: keys }, actor: user.id }).toArray();
    const byId = new Map(prior.map(row => [row.invoiceId, row]));
    const items = [];
    for (const [index, item] of plan.items.entries()) {
      const inv = visible.get(item.id);
      const previous = byId.get(item.id);
      if (previous) {
        items.push(inv ? result(previous) : { id: item.id, ok: false, reason: denied });
        continue;
      }
      const receipt: Receipt = { _id: keys[index], invoiceId: item.id, actor: user.id, date: new Date(),
        action: plan.options.action, options: plan.options, input: item, ok: false };
      const expired = Date.now() - plan.createdAt.getTime() > 30 * 60_000;
      const reason = !inv ? denied : item.excluded || exclusion(plan.options, item, inv) ||
        (expired ? 'Предпросмотр устарел. Повторите выбор' : undefined);
      if (reason || !inv) {
        items.push(result(await this.reject(receipt, reason || denied)));
        continue;
      }
      try {
        await this.apply(receipt, inv, user, scope);
        items.push({ id: item.id, ok: true });
      } catch (error) {
        // Ответ мог потеряться уже после коммита, в том числе у параллельного запуска.
        const saved = await this.receipts.findOne({ _id: receipt._id });
        if (saved) items.push(result(saved));
        else if (error instanceof HttpException && error.getStatus() < 500) {
          items.push(result(await this.reject(receipt, error.message)));
        } else {
          throw new ServiceUnavailableException('Не удалось проверить результат. Повторите подтверждение с тем же ключом');
        }
      }
    }
    return { items };
  }

  private async reject(receipt: Receipt, reason: string): Promise<Receipt> {
    const saved = await this.receipts.findOneAndUpdate({ _id: receipt._id },
      { $setOnInsert: { ...receipt, reason } }, { upsert: true, returnDocument: 'after' });
    if (!saved) throw new ServiceUnavailableException('Не удалось проверить запись в журнале');
    return saved;
  }

  private async apply(receipt: Receipt, inv: ImportInvoice, user: AuthenticatedUser, scope: StockScope | null) {
    const { input, options, invoiceId } = receipt;
    // Уникальная квитанция и штатная операция коммитятся вместе. Любая ошибка откатывает обе.
    const beforeWrite = async (session: ClientSession) => {
      assertRights(user);
      await this.checkTarget(options, user, session);
      const fresh = await this.register.forAction(invoiceId, user, scope, session);
      const reason = exclusion(options, input, fresh);
      if (reason) throw new ConflictException(reason);
      await this.receipts.insertOne({ ...receipt, ok: true }, { session });
    };
    if (options.action === 'payment') {
      await this.invoices.addImportPayment(invoiceId, {
        clientUid: receipt._id, date: options.date!, note: options.basis!.trim(), amount: input.amount!,
        payerCompanyId: inv.companyId, version: inv.invoiceVersion,
      }, user.id, beforeWrite);
      // Общий журнал платежей может распознать повтор ещё до начала транзакции.
      if (!await this.receipts.findOne({ _id: receipt._id, ok: true }, { projection: { _id: 1 } })) {
        throw new ConflictException('Для платежа нет квитанции группового действия. Проверьте карточку счёта');
      }
    } else if (options.action === 'direct') {
      await this.supply.receiveInvoiceDirect(invoiceId, input.lines!.map(line => line.id),
        destination(options), user.id, scope, beforeWrite);
    } else if (options.action === 'stock') {
      const lines = input.lines!.map(line => ({ ...line, clientUid: digest(receipt._id + ':' + line.id) }));
      await this.supply.receiveInvoiceStock(invoiceId, options.warehouseId!, lines,
        { userId: user.id, userName: user.username }, scope, beforeWrite);
    } else {
      throw new ConflictException(consequences.cancel);
    }
  }
}
