import type { BasketRowDto } from './dto-baskets';

type SourceRow = BasketRowDto & { cuttingNeedsReview?: boolean };
const prefix = /^\s*Хлысты:\s*/iu;
export const hasStoredCutting = (notes?: string) => notes?.split(/\r?\n/u).some(line => prefix.test(line)) ?? false;
const variant = /^([\d\s]+(?:,\d+)?)\s+шт\s+×\s+([\d\s]+(?:,\d+)?)\s+м$/u;
const ruNumber = (value: string) => Number(value.replace(/\s/gu, '').replace(',', '.'));
const ruText = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 6 });
const pieceMode = (unit?: string | null) => {
  const label = unit?.trim().toLowerCase();
  return label === 'м' ? 'metres' : label === 'шт' ? 'pieces' : null;
};

/** Формат одинаков для сохранения и следующего запуска после возврата заявки на доску. */
export function writeTemplateCutting(unit: string, lengths: Map<number, number>, unknownQty: number) {
  if (!lengths.size) return '';
  const mode = pieceMode(unit);
  const details = [...lengths].map(([length, qty]) => {
    const pieces = mode === 'pieces' ? qty : mode === 'metres' ? qty / length : NaN;
    const count = Math.round(pieces);
    if (Number.isSafeInteger(count) && count > 0 && Math.abs(count - pieces) < 1e-8) return `${ruText(count)} шт × ${ruText(length)} м`;
    return `${ruText(qty)} ${unit} без подтверждённого раскроя на длину ${ruText(length)} м`;
  });
  if (unknownQty > 0) details.push(`${ruText(unknownQty)} ${unit} без указания длины`);
  return `Хлысты: ${details.join('; ')}`;
}

/** Формат исходного bulk из request-cart-output.js: количество хлыстов × длина. */
export function sourceCutting(row: BasketRowDto): SourceRow[] {
  const lines = row.note?.split(/\r?\n/u) ?? [];
  const instructions = lines.filter(line => prefix.test(line));
  if (!instructions.length) return [row];
  const mode = pieceMode(row.unit);
  const invalid = [{ ...row, cuttingNeedsReview: true }];
  if (!mode || instructions.length !== 1) return invalid;
  const note = lines.filter(line => !prefix.test(line)).join('\n').trim();
  const parsed: SourceRow[] = [];
  for (const detail of instructions[0].replace(prefix, '').split(';')) {
    const match = detail.trim().match(variant);
    if (!match) return invalid;
    const pieces = ruNumber(match[1]);
    const lengthM = ruNumber(match[2]);
    if (!Number.isSafeInteger(pieces) || pieces <= 0 || !Number.isFinite(lengthM) || lengthM <= 0) return invalid;
    parsed.push({ ...row, note: parsed.length ? undefined : note, qty: mode === 'pieces' ? pieces : pieces * lengthM,
      orderLengthM: lengthM, pipe: { unitMode: mode, lengthM } });
  }
  const total = parsed.reduce((sum, item) => sum + item.qty, 0);
  return Math.abs(total - row.qty) <= Math.max(0.000001, row.qty * 1e-9) ? parsed : invalid;
}
