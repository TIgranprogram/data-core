import { BadRequestException, ConflictException } from '@nestjs/common';
import { parseSheetDate } from '../../common/date-parse';
import { legalHash } from '../../common/legal/legal-utils';
import type { IntakeMaterialPlanRowDto, SupplyInvoiceIntakeDto } from './dto-invoice-intake';
import { cents, financials, moneyValue, roundMoney } from './invoice-financials';
import { normInvoiceNo } from './supply-invoice-rules';

function materialPlanFor(rows: IntakeMaterialPlanRowDto[], lines: { rowKey: string }[]) {
  const plan = new Map<string, IntakeMaterialPlanRowDto>();
  for (const row of rows) {
    if (Array.isArray(row)) throw new BadRequestException('Уточните строку товарного плана');
    const rowKey = row.rowKey.trim();
    const item = { ...row, rowKey, article: row.article.trim() };
    for (const field of ['color', 'internalArticle', 'materialGrade', 'standardRef', 'assortment'] as const) {
      if (row[field] === undefined) continue;
      item[field] = row[field].trim();
      if (!item[field]) throw new BadRequestException('Уточните признаки товарной строки');
    }
    if (item.dimensions) {
      if (item.dimensions.some(d => !d.type || !(d.value > 0) || d.isImmutable !== undefined)
        || new Set(item.dimensions.map(d => d.type)).size !== item.dimensions.length) {
        throw new BadRequestException('Уточните размеры товарной строки');
      }
      item.dimensions = [...item.dimensions].sort((a, b) => a.type.localeCompare(b.type));
    }
    if (item.materialId) item.materialId = item.materialId.toLowerCase();
    if (item.categoryId) item.categoryId = item.categoryId.toLowerCase();
    if (!rowKey || plan.has(rowKey) || !item.article || row.verified !== true) {
      throw new BadRequestException('Подтвердите каждую товарную строку один раз и укажите артикул');
    }
    if (item.createIfMissing && (!item.categoryId || !item.materialKind || item.materialId || item.internalArticle)) {
      throw new BadRequestException('Для создания укажите категорию и вид материала без ссылки на другую карточку');
    }
    plan.set(rowKey, item);
  }
  if (plan.size !== lines.length || lines.some(line => !plan.has(line.rowKey))) {
    throw new BadRequestException('Товарный план должен соответствовать всем строкам счёта');
  }
  return lines.map(line => plan.get(line.rowKey)!);
}

/** Один снимок для проверки запроса, записи и независимого восстановления из текущих строк. */
export function prepareInvoiceIntake(dto: SupplyInvoiceIntakeDto) {
  const date = parseSheetDate(dto.date);
  if (!date || date.toISOString().slice(0, 10) !== dto.date) throw new BadRequestException('Укажите существующую дату счёта в формате ГГГГ-ММ-ДД');
  const no = dto.no.trim();
  const noKey = normInvoiceNo(no);
  if (!noKey) throw new BadRequestException('Укажите полный номер счёта');
  const gross = moneyValue(dto.gross, 'Итог счёта', true);
  const vatAmount = dto.vatAmount === undefined ? undefined : moneyValue(dto.vatAmount, 'НДС счёта');
  if (dto.vatMode === 'none' && ((dto.vatRate ?? 0) !== 0 || (vatAmount ?? 0) !== 0)) {
    throw new BadRequestException('Для счёта без НДС ставка и НДС должны быть нулевыми или отсутствовать');
  }
  const seen = new Set<string>();
  const lines = dto.lines.map(line => {
    const rowKey = line.rowKey.trim();
    const title = line.title.trim();
    const unit = line.unit.trim();
    if (!rowKey || seen.has(rowKey)) throw new BadRequestException('Каждой строке счёта нужен отдельный ключ');
    if (!title || !unit || !Number.isFinite(line.qty) || line.qty <= 0) throw new BadRequestException('Заполните наименование, единицу и положительное количество строки');
    seen.add(rowKey);
    const unitPrice = moneyValue(line.unitPrice, 'Цена за единицу');
    const amount = moneyValue(line.amount, 'Сумма строки');
    if (cents(roundMoney(unitPrice * line.qty)) !== cents(amount)) throw new BadRequestException(`Строка «${title}»: сумма не совпадает с количеством × цену`);
    return { rowKey, title, qty: line.qty, unit, unitPrice, amount };
  });
  const { uid, sourceSha256, vatMode, vatRate, currency } = dto;
  const payerCompanyId = dto.payerCompanyId.toLowerCase();
  const supplierId = dto.supplierId.toLowerCase();
  const fileId = dto.fileId.toLowerCase();
  if (payerCompanyId === supplierId) throw new BadRequestException('Поставщик и наша компания должны быть разными организациями');
  const payload = {
    uid, sourceSha256, supplierId, payerCompanyId, fileId, no, date: dto.date, currency, gross, vatMode,
    ...(vatRate !== undefined ? { vatRate } : {}), ...(vatAmount !== undefined ? { vatAmount } : {}), lines,
    ...(dto.materialPlan !== undefined ? { materialPlan: materialPlanFor(dto.materialPlan, lines) } : {}),
  };
  const headerTax = { currency, vatMode, vatRate, declaredVatAmount: vatAmount };
  const inputLines = lines.map((line, index) => ({ _id: String(index), title: line.title, qty: line.qty }));
  const financialLines = Object.fromEntries(lines.map((line, index) => [
    String(index), { sourceUnitPrice: line.unitPrice, sourceLineAmount: line.amount },
  ]));
  const valuation = financials({ ...headerTax, financialLines }, inputLines);
  if (valuation.sourceAmount === null || cents(valuation.sourceAmount) !== cents(gross)) throw new BadRequestException('Итог счёта не совпадает с суммой строк');
  if (vatAmount !== undefined && (valuation.calculatedVatAmount === null || cents(valuation.calculatedVatAmount) !== cents(vatAmount))) {
    throw new BadRequestException('НДС счёта не совпадает с расчётом по строкам');
  }
  return {
    payload,
    date,
    noKey,
    headerTax,
    payloadHash: legalHash(payload),
    businessKey: legalHash([supplierId, payerCompanyId, noKey, dto.date]),
    pricesRub: valuation.requests.map(line => line.accountingLineAmountRub!),
  };
}

/** Сверка назначения заявки по закрытому снимку. Для старых квитанций хеш не меняется. */
export function restoreIntakeMaterialPlan(
  lines: { requestId: unknown; plan?: IntakeMaterialPlanRowDto; materialId?: unknown; categoryId?: unknown }[],
  rows: { _id: unknown; materialId?: unknown; categoryId?: unknown; article?: unknown; color?: unknown }[],
): IntakeMaterialPlanRowDto[] | undefined {
  if (!lines.some(line => line.plan)) return undefined;
  const byId = new Map(rows.map(row => [String(row._id), row]));
  return lines.map(({ requestId, plan, materialId, categoryId }) => {
    const row = byId.get(String(requestId));
    if (!plan || !row || !materialId || String(row.materialId) !== String(materialId)
      || String(row.categoryId) !== String(categoryId) || row.article !== plan.article || row.color !== plan.color) {
      throw new ConflictException('Товарная привязка счёта изменилась');
    }
    return plan;
  });
}

export type PreparedInvoiceIntake = ReturnType<typeof prepareInvoiceIntake>;
export const intakeLineUid = (uid: string, rowKey: string) => 'c169-supply-' + legalHash([uid, rowKey]);
