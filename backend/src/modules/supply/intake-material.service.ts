import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type ClientSession, type Model, Types } from 'mongoose';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { inScope, type StockScope } from '../../common/stock-scope';
import { Material, type MaterialDocument } from '../material/material.schema';
import { MaterialService } from '../material/material.service';
import { StockService } from '../stock/stock.service';
import type { IntakeMaterialPlanRowDto } from './dto-invoice-intake';
import { matchIntakeMaterial, normalizeIntake as norm, type IntakeCard } from './intake-material-match';
import type { PreparedInvoiceIntake } from './supply-invoice-intake-values';

type Card = IntakeCard & Pick<Material, 'categoryId' | 'materialKind' | 'standardRef' | 'materialGrade' | 'assortment'>
  & { dimensions?: { type: string; value: number }[] };
type Binding = { materialId: Types.ObjectId; categoryId?: Types.ObjectId; article: string; color?: string };
type Payload = PreparedInvoiceIntake['payload'];

function sameVariant(item: IntakeMaterialPlanRowDto, card: Card) {
  const dimensions = card.dimensions ?? [];
  return (!item.materialId || card.id === item.materialId)
    && (!item.categoryId || String(card.categoryId) === item.categoryId)
    && (!item.materialKind || card.materialKind === item.materialKind)
    && (['materialGrade', 'standardRef', 'assortment'] as const).every(field => norm(item[field]) === norm(card[field]))
    && dimensions.length === (item.dimensions?.length ?? 0)
    && (item.dimensions ?? []).every(d => dimensions.some(v => v.type === d.type && v.value === d.value));
}

@Injectable()
export class IntakeMaterialService {
  constructor(
    @InjectModel(Material.name) private readonly materials: Model<MaterialDocument>,
    private readonly catalog: MaterialService,
    private readonly stock: StockService,
  ) {}

  /** Один проход по проекции на документ. Не теряем архив, старые пробелы и коды в других полях. */
  private async candidates(data: Payload, plan: IntakeMaterialPlanRowDto[], user: AuthenticatedUser, scope: StockScope | null, session: ClientSession) {
    const titles = new Set(data.lines.map(line => norm(line.title)));
    const codes = new Set(plan.flatMap(row => [norm(row.article), norm(row.internalArticle)]).filter(Boolean));
    const result: Card[] = [];
    const cursor = this.materials.find({}).setOptions({ includeSoftDeleted: true }).session(session)
      .select('name invoiceName unit article internalArticle sku colors categoryId organizationId materialKind materialGrade standardRef assortment dimensions deletedAt isProfile needsName')
      .lean().cursor();
    for await (const card of cursor) {
      const internalArticle = (card as { internalArticle?: string }).internalArticle;
      if (!titles.has(norm(card.name)) && !titles.has(norm(card.invoiceName))
        && ![card.article, card.sku, internalArticle].some(c => codes.has(norm(c)))) continue;
      if (!inScope(scope, card) || (user.organizationId && card.organizationId && user.organizationId !== String(card.organizationId))) {
        throw new ForbiddenException('Совпадение вне доступной номенклатуры');
      }
      if (card.isProfile || card.needsName || card.materialKind === 'part') {
        throw new ConflictException('Проверьте назначение и название позиции в каталоге');
      }
      if ((card.categoryId != null && !Types.ObjectId.isValid(card.categoryId))
        || (card.dimensions != null && (!Array.isArray(card.dimensions) || card.dimensions.some(d => !d?.type || !(d.value > 0))))
        || (card.colors != null && !Array.isArray(card.colors))) {
        throw new ConflictException('Проверьте категорию, размеры и цвета в карточке');
      }
      result.push({ ...card, internalArticle, id: String(card._id), deleted: card.deletedAt != null,
        categoryId: card.categoryId ? new Types.ObjectId(String(card.categoryId)) : undefined });
    }
    return result;
  }

  /** На просмотре только проверяем. При записи используем ту же сессию, что для счёта и заявок. */
  async resolve(data: Payload, user: AuthenticatedUser | undefined, scope: StockScope | null, session: ClientSession, write: boolean) {
    const bindings: Binding[] = [];
    const plan = data.materialPlan;
    if (!plan) return bindings;
    if (!user) throw new ForbiddenException('Для подбора номенклатуры нужен доступ к складу');
    if (!session.inTransaction()) throw new ConflictException('Подбор товара требует транзакции счёта');
    if (write) await this.stock.acquireCatalogNames(data.lines.map(line => line.title), session);
    const cards = await this.candidates(data, plan, user, scope, session);
    const existing = new Set(cards.map(card => card.id));
    const links = new Map<string, Types.ObjectId>();
    const previewed = new Set<string>();
    for (const [index, item] of plan.entries()) {
      const { title, unit } = data.lines[index];
      const result = matchIntakeMaterial({ title, unit, ...item }, cards);
      const review = (reason: string) => new ConflictException('Строка ' + item.rowKey + '. На сверку. ' + reason);
      if (result.kind === 'review') throw review(result.reason);
      let card: Card;
      if (result.kind === 'create') {
        if (!item.createIfMissing || !item.categoryId || !item.materialKind || item.materialId || item.internalArticle) {
          throw review('Не найдена подтверждённая карточка для привязки');
        }
        if (title.length > 256 || unit.length > 32) throw review('Название или единица превышает ограничение карточки');
        await this.catalog.assertNewInScope(item.categoryId, scope);
        if (!write && !previewed.has(item.categoryId)) {
          await this.catalog.assertCanCreateInCategory(item.categoryId, user.organizationId, session);
          previewed.add(item.categoryId);
        }
        const input = {
          name: title, article: item.article, unit, categoryId: item.categoryId, materialKind: item.materialKind,
          colors: item.color ? [item.color] : [], dimensions: item.dimensions,
          standardRef: item.standardRef, materialGrade: item.materialGrade, assortment: item.assortment,
        };
        // И на просмотре имитируем следующую строку по уже выбранному товару.
        const created = write ? await this.catalog.create(input, user.organizationId, session) : undefined;
        card = { ...input, id: String(created?._id ?? new Types.ObjectId()), categoryId: new Types.ObjectId(item.categoryId), sku: created?.sku };
        cards.push(card);
      } else {
        card = cards.find(c => c.id === result.id)!;
        if (!sameVariant(item, card)) throw review('Изменились карточка, категория, марка или размеры');
      }
      const materialId = new Types.ObjectId(card.id);
      if (write && existing.has(card.id)) links.set(card.id, materialId);
      bindings.push({
        materialId, categoryId: card.categoryId, article: item.article, color: item.color,
      });
    }
    // Созданные здесь карточки уже заблокированы своей вставкой.
    if (links.size) await this.catalog.lockForIntake([...links.values()], session);
    return bindings;
  }
}
