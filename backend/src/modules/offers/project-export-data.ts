import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import type { ProjectTemplate } from './project-template';

export interface ProjectExport {
  title: string;
  customer: string;
  revision: number;
  companies: { name: string; markupPct: number; pdfEdition?: number; template?: ProjectTemplate; number?: string }[];
  previews?: (Buffer | undefined)[];
  lines: {
    sourceKey?: string; sourceNo: string; name: string; description: string; unit: string; quantity: number;
    article: string; basePrice: number | null; markupPct: number | null; priceSource: string; priceUrl: string;
    estimated?: boolean; review: string; issues: string[]; image?: Buffer;
  }[];
  issues: string[];
}

export type ExportLine = ProjectExport['lines'][number];
export type ExportCompany = ProjectExport['companies'][number];

export function companyText({ template }: ExportCompany) {
  if (!template) return [];
  return [
    ['Оплата', template.payment], ['Поставка', template.delivery],
    ['Гарантия', template.warranty], ['Реквизиты', template.details],
  ].filter(([, value]) => value.trim()).map(([label, value]) => label + '  ·  ' + value);
}

// Цвет текста на заданной фирмой заливке выбираем по относительной яркости.
export function accentText(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#FFFFFF';
}

// Денежные расчёты в копейках. Округление половины вверх после каждой операции,
// включая промежуточную наценку строки. Дробное количество хранит до трёх знаков.
const scaled = (value: number, scale: number) => BigInt(Math.round(value * scale));
const markup = (kopecks: bigint, percent: number) =>
  (kopecks * (10000n + scaled(percent, 100)) + 5000n) / 10000n;

export function projectPrice(basePrice: number, markupPct: number, companyPct: number): number {
  return Number(markup(markup(scaled(basePrice, 100), markupPct), companyPct)) / 100;
}

export function projectTotal(unitPrice: number, quantity: number): number {
  return Number((scaled(unitPrice, 100) * scaled(quantity, 1000) + 500n) / 1000n) / 100;
}

type PriceLine = Pick<ExportLine, 'basePrice' | 'markupPct' | 'quantity' | 'sourceNo'>;

// Один расчёт для редактора, согласования, PDF и Excel.
export function calculateLines<T extends PriceLine>(lines: T[], companyPct: number) {
  let total = 0n, priced = 0;
  const rows = lines.map(line => {
    if (line.basePrice == null) return { line, price: null, amount: null };
    const price = projectPrice(line.basePrice, line.markupPct ?? 0, companyPct);
    const amount = projectTotal(price, line.quantity);
    total += scaled(amount, 100);
    if (amount <= 0 || total > 999999999999999n) {
      throw new BadRequestException('Проверьте точность цены и суммы в строке ' + line.sourceNo);
    }
    priced++;
    return { line, price, amount };
  });
  return { rows, priced, total: priced ? Number(total) / 100 : null };
}

// Вид образца зависит от заполнения цен. Выпуск и номер проверяются отдельно.
export function allPrices(project: ProjectExport) {
  return project.lines.length > 0 && project.lines.every(l => (l.basePrice ?? 0) > 0);
}

export function variants(project: ProjectExport) {
  return project.companies.length ? project.companies : [{ name: 'Базовый расчёт', markupPct: 0 }];
}

export function description(line: ExportLine) {
  const full = (line.description || '').trim();
  return full.startsWith(line.name + '\n') ? full.slice(line.name.length + 1) : full;
}

export function reviewText(line: ExportLine) {
  return [...new Set([line.review, ...line.issues].filter(Boolean))].join('\n');
}

export function sourceUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Нет адреса, остаётся подпись. */ }
}

// Одно локальное превью на позицию для всех фирм. Убираем метаданные оригинала.
export async function thumbnails(project: ProjectExport) {
  if (project.previews) return project.previews;
  const images: (Buffer | undefined)[] = [];
  for (const { image } of project.lines) {
    images.push(image ? await sharp(image).rotate().resize(336, 280, { fit: 'contain', background: 'white' })
      .flatten({ background: 'white' }).png().toBuffer() : undefined);
  }
  return images;
}

// Во внешние образцы уходит только признак, без замечаний и источника цены.
export function estimatedPrice(line: Pick<ExportLine, 'basePrice' | 'review'>) {
  return (line.basePrice ?? 0) > 0 && /^АНАЛОГ\s*·/iu.test((line.review || '').trimStart());
}

export function projectCalculation(project: ProjectExport, company: ExportCompany) {
  return calculateLines(project.lines, company.markupPct);
}
