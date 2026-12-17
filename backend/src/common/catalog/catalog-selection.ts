import { galleryType } from './gallery-type';
import { WHEEL_AXES, wheelSpecs, type WheelAxis } from './catalog-wheel';
import { normSearch } from '../text/search-norm';

const METRIC_TOKEN = /^м\d+(?:\.\d+)?(?:х\d+(?:\.\d+)?)*$/u;
const METRIC_IN_NAME = /(?<![а-яa-z\d.])м(\d+(?:\.\d+)?)(?:х(\d+(?:\.\d+)?))?(?!\d|\.\d)/u;
const NUMERIC_CHAIN = /^\d+(?:\.\d+)?(?:х\d+(?:\.\d+)?)+$/u;
const NUT_WORD = /^гайк(?:а|и|у|е|ой|ам|ами|ах|ок)?$/u;

/** Пробелы вокруг разделителей только в размерной последовательности, остальные слова не меняются. */
function compactStockDimensions(value: unknown): string {
  return String(value ?? '').replace(/(?:[Øø⌀Фф]\s*)?\d+(?:[.,]\d+)?(?:\s*[×xх*]\s*\d+(?:[.,]\d+)?)+/giu,
    size => size.replace(/\s*[×xх*]\s*/giu, '×').replace(/([Øø⌀Фф])\s+/gu, '$1')
      .replace(/\d+(?:[.,]\d+)?/gu, n => String(Number(n.replace(',', '.')))));
}

/** Нормализует складскую строку, оставляя прежний поиск по частям слова и кодам. */
export function normalizeStockSearch(value: unknown): string {
  return normSearch(compactStockDimensions(value))
    .replace(/(?<![а-яa-z\d.])м\s*(\d+(?:\.\d+)?)/gu, (_, diameter: string) => 'м' + Number(diameter));
}

export function stockSearchTokens(query: unknown): string[] {
  return normalizeStockSearch(query).split(' ').filter(Boolean).map(token => NUT_WORD.test(token) ? 'гайк' : token);
}

/** Точные границы метрического размера, включая дробь и длину. Сечение трубы по-прежнему может начинаться с Ø. */
export function stockSearchMatcher(tokens: readonly string[]): (fields: readonly unknown[]) => boolean {
  const checks = tokens.map(token => {
    const escaped = token.replace(/\./g, '\\.');
    const boundary = METRIC_TOKEN.test(token) ? 'а-яa-z\\d.' : NUMERIC_CHAIN.test(token) ? '\\d.' : '';
    if (!boundary) return (hay: string) => hay.includes(token);
    const exact = new RegExp(`(?<![${boundary}])${escaped}(?!\\d|\\.\\d)`, 'u');
    return (hay: string) => exact.test(hay);
  });
  return fields => {
    const hay = fields.filter(Boolean).map(normalizeStockSearch).join(' ');
    return checks.every(check => check(hay));
  };
}

/** Порядок и правила совпадают с TYPE_FAMILIES в PWA по проверке паритета C318. */
export const STOCK_FAMILY_RULES = [
  { id: 'rig', label: 'Такелаж и цепи', re: /рым|[cс]коб|шакле|вертлюг|цеп|х[ао]мут|карабин|зажим|петл|винт-кольц|такелаж/i },
  { id: 'washer', label: 'Шайбы', re: /шайб/i },
  { id: 'bolt', label: 'Болты и анкеры', re: /болт|анкер|дюбел/i },
  { id: 'nut', label: 'Гайки', re: /гайк/i },
  { id: 'screw', label: 'Саморезы и шурупы', re: /саморез|шуруп/i },
  { id: 'vint', label: 'Винты и шпильки', re: /^винт|шпильк/i },
  { id: 'rivet', label: 'Заклёпки', re: /закл[её]пк/i },
  { id: 'pipe', label: 'Трубы', re: /^труб/i },
  { id: 'sheet', label: 'Листы и профиль', re: /^лист|^профил|рифл|сетк/i },
  { id: 'cut', label: 'Сверла, фрезы, диски', re: /сверл|фрез|^бит[аы]?(\s|$)|^диск|^круг|цанг|лезви|^нож/i },
  { id: 'tool', label: 'Инструмент', re: /молот|рулетк|микрометр|штангенц|уровень|пистолет|шпател|[cс]труб|инструмент|весы|набор|сменн/i },
  { id: 'ppe', label: 'Защита и одежда', re: /перчатк|костюм|маска|пелерин/i },
  { id: 'chem', label: 'Краска, клей, плёнка', re: /краск|маркер|шпаклев|шпаклёв|шпатл|полиэтил|стреппинг|клей|смазк|скотч|стрейч|упаков|лент|рулоны|вспен|пэт/i },
  { id: 'bearing', label: 'Подшипники и пружины', re: /подшипник|^вал(\s|$)|модуль линейн|пружин|колес|втулк/i },
  { id: 'elec', label: 'Электрика', re: /неон|ибп|wi-?fi|роутер|блок|разъ[её]м|быстроразъ|марганц|lc\d/i },
  { id: 'play', label: 'Игровое оборудование', re: /качел|сиден/i },
  { id: 'fix', label: 'Крепёж и фурнитура', re: /соедин|креплен|фиксатор|прижим|заглушк|колпач|^опор|гильз|демпфер|пластин|подошв|механизм|^ручк/i },
] as const;
const LENGTH_FAMILIES = new Set(['bolt', 'screw', 'vint', 'rivet']);
const STANDARD = /(?:DIN|ГОСТ(?:\s+Р)?|GOST|ISO|ИСО|EN)\s*\d+(?:[.-]\d+)*(?:[A-ZА-Я])?(?:\s*[-–]\s*\d{2,4})?/iu;

export const STOCK_CATALOG_AXES = ['family', 'type', 'thread', 'length', 'pitch', 'standard'] as const;
const WITH_WHEELS = [...STOCK_CATALOG_AXES, ...WHEEL_AXES] as const;
type Axis = typeof WITH_WHEELS[number];
export interface StockCatalogChoice { id: string; label: string }
type CountedChoice = StockCatalogChoice & { count: number; keep?: Axis[] };
type CatalogFacets = Partial<Record<Axis, StockCatalogChoice>>;
export type StockCatalogSelection = Partial<Record<Axis, string>>;
export type StockCatalogCounts = Record<typeof STOCK_CATALOG_AXES[number], CountedChoice[]> & Partial<Record<WheelAxis, CountedChoice[]>>;

export interface StockCatalogRow {
  name?: string | null;
  article?: string | null;
  sku?: string | null;
  pdmCode?: string | null;
  fullName?: string | null;
  invoiceName?: string | null;
  materialKind?: string | null;
  typeName?: string | null;
  standardRef?: string | null;
  assortment?: string | null;
  metal?: 'pipe' | 'sheet' | null;
  dims?: { length?: number | null; diameter?: number | null };
}

const choice = (label: string, id = label) => ({ id, label });
const displayNumber = (id: string) => choice(id.replace('.', ','), id);
const realMetal = (row: StockCatalogRow) => row.materialKind === 'fastener' || row.materialKind === 'purchased' ? null : row.metal;

/** Ровно прежние признаки ft в складском каталоге. Для труб 0 означает отсутствие длины у обрезка. */
export function stockCatalogPipe(row: StockCatalogRow): string | null {
  const assortment = String(row.assortment ?? '');
  if (realMetal(row) !== 'pipe' || !/^(?:труб[аы][\s,].*?)?(?:[Øø]\s*\d|\d\s*[×xх*]\s*\d)/iu.test(assortment.trim())) return null;
  const kind = /нерж/iu.test(row.name ?? '') ? 'steel' : row.dims?.diameter ? 'round' : 'rect';
  return `${kind}|${assortment}|${row.dims?.length || 0}`;
}

export function stockCatalogDiameter(row: StockCatalogRow): number | null {
  return stockCatalogPipe(row) || realMetal(row) === 'sheet' ? null : row.dims?.diameter || null;
}

function displayName(row: StockCatalogRow): string {
  const name = String(row.name ?? '').trim();
  const codes = [row.article, row.pdmCode, row.sku].filter(Boolean).map(code => String(code).trim());
  if (name && !codes.includes(name)) return name;
  const titles = [row.fullName, row.invoiceName];
  if (row.pdmCode && ['fastener', 'purchased'].includes(row.materialKind ?? '') && /[а-яё]{2,}|[a-z]{2,}\s/iu.test(row.assortment ?? '')) titles.push(row.assortment);
  return titles.map(value => String(value ?? '').trim()).find(title => title && !codes.includes(title)) || name;
}

export function stockWheelSpecs(row: StockCatalogRow) {
  if (realMetal(row)) return;
  const name = displayName(row);
  if ([row.article, row.pdmCode, row.sku].some(code => String(code ?? '').trim() === name)) return;
  return wheelSpecs(name);
}

/** Метрики гайки и стержневого крепежа читаются по-разному. Размеры других товаров остаются в штатных признаках. */
export function stockCatalogFacets(row: StockCatalogRow, gallery = false, wheels = false): CatalogFacets {
  const name = displayName(row);
  const manual = String(row.typeName ?? '').trim();
  const brief = gallery && !manual && realMetal(row) !== 'sheet' && !stockCatalogPipe(row) ? galleryType(name) : '';
  const source = manual || brief || name;
  const family = STOCK_FAMILY_RULES.find(({ re }) => re.test(source));
  const familyId = family?.id ?? 'other';
  const facets: CatalogFacets = { family: choice(family?.label ?? 'Прочее', familyId) };

  const leading = source.split(/,\s|[;,](?!\d)|\s+[mм]\s*\d|\s*\b(?:DIN|ISO|GOST)\s*\d|\s+ГОСТ\s*\d/iu, 1)[0].trim();
  const kind = manual || (gallery ? brief : (family && leading ? leading.replace(/\s+(?:[Øø]?\d.*|мм)$/iu, '').trim() : ''));
  if (kind) facets.type = choice(kind[0].toLocaleUpperCase('ru') + kind.slice(1), kind.toLocaleLowerCase('ru').replace(/ё/g, 'е'));
  if (wheels) {
    const specs = stockWheelSpecs(row);
    if (specs) for (const axis of WHEEL_AXES) {
      const label = specs[axis];
      if (label) facets[axis] = choice(label, axis === 'wheelKind' ? label.toLowerCase() : label.replace(',', '.'));
    }
  }

  const standard = (row.standardRef || name.match(STANDARD)?.[0] || '').trim().replace(/\s+/gu, ' ').toUpperCase();
  if (standard) {
    const label = standard.replace(/^(DIN|ГОСТ(?: Р)?|GOST|ISO|ИСО|EN)\s*(?=\d)/u, '$1 ');
    facets.standard = choice(label, label.replace(/\s+/gu, ' '));
  }
  const metric = normalizeStockSearch(name).match(METRIC_IN_NAME) || normalizeStockSearch(row.assortment).match(METRIC_IN_NAME);
  if (metric && (LENGTH_FAMILIES.has(familyId) || ['washer', 'nut', 'rig'].includes(familyId))) {
    facets.thread = choice('М' + metric[1].replace('.', ','), 'M' + metric[1]);
  }
  const statedPitch = name.match(/шаг(?:ом)?(?:\s+резьбы)?\s*[:=]?\s*(\d+(?:[.,]\d+)?)/iu)?.[1];
  const pitch = statedPitch || (familyId === 'nut' ? metric?.[2] : undefined);
  if (pitch) facets.pitch = displayNumber(String(Number(pitch.replace(',', '.'))));

  if (!['nut', 'washer'].includes(familyId) && !stockCatalogPipe(row) && realMetal(row) !== 'sheet') {
    const length = row.dims?.length || (LENGTH_FAMILIES.has(familyId) ? Number(metric?.[2]) : 0);
    if (length > 0) facets.length = displayNumber(String(length));
  }
  return facets;
}

const DEPENDS_ON_FAMILY = ['family', 'type', 'length', 'pitch', 'standard'] as const;
const dependentAxes: Partial<Record<Axis, readonly Axis[]>> = { family: DEPENDS_ON_FAMILY };
const choiceKey = (axis: Axis, id: string) => axis === 'type' || axis === 'standard' || axis === 'wheelKind' ? normalizeStockSearch(id) : id;

export function stockCatalogRequest(query: Record<string, unknown>, stock = false): { selection: StockCatalogSelection; includeCounts: boolean } {
  const selection: StockCatalogSelection = {};
  for (const axis of stock ? WITH_WHEELS : STOCK_CATALOG_AXES) {
    const value = query['catalog' + axis[0].toUpperCase() + axis.slice(1)];
    if (typeof value === 'string' && value.trim()) selection[axis] = value.trim();
  }
  return { selection, includeCounts: query.catalogFacets === '1' };
}

/** Накопление по потоку: потребитель подаёт только доступные строки и сам выбирает страницу. */
export function createStockCatalogCollector(selection: StockCatalogSelection, includeCounts: boolean, gallery = false, stock = false) {
  const wheels = stock && (/^(круг|диск)(?:\s|$)/iu.test(selection.type ?? '') || WHEEL_AXES.some(axis => selection[axis]));
  const axes = wheels ? WITH_WHEELS : STOCK_CATALOG_AXES;
  const active = axes.flatMap(axis => {
    const id = selection[axis];
    return id ? [{ axis, key: choiceKey(axis, id) }] : [];
  });
  const counts = Object.fromEntries(axes.map(axis => [axis, new Map()])) as Record<Axis, Map<string, CountedChoice>>;
  const accept = (row: StockCatalogRow, countRow = true) => {
    if (!includeCounts && !active.length) return true;
    const values = stockCatalogFacets(row, gallery, wheels);
    const unmatched = active.flatMap(({ axis, key }) => {
      const value = values[axis];
      return value && choiceKey(axis, value.id) === key ? [] : [axis];
    });
    if (includeCounts && countRow) {
      for (const axis of axes) {
        const value = values[axis];
        const dependencies = dependentAxes[axis];
        if (!value || unmatched.some(key => dependencies ? !dependencies.includes(key) : key !== axis)) continue;
        const key = choiceKey(axis, value.id);
        const current: CountedChoice = counts[axis].get(key) ?? { ...value, count: 0 };
        if (dependencies) {
          const keep = dependencies.filter(key => key !== axis && selection[key] && !unmatched.includes(key));
          const weight = (keys: Axis[]) => keys.length * 32 + keys.reduce((score, key) => score + (16 >> dependencies.indexOf(key)), 0);
          const score = weight(keep);
          const previous = weight(current.keep ?? []);
          if (score > previous) { current.keep = keep; current.count = 1; }
          else if (score === previous) current.count++;
        } else current.count++;
        counts[axis].set(key, current);
      }
    }
    return !unmatched.length;
  };
  const catalogFacets = (): StockCatalogCounts | undefined => includeCounts ? Object.fromEntries(axes.map(axis => [
    axis, [...counts[axis].values()].sort((a, b) => {
      if (axis === 'type' || axis === 'family' || axis === 'wheelKind') return b.count - a.count || a.label.localeCompare(b.label, 'ru', { numeric: true });
      if (axis === 'standard') return a.label.localeCompare(b.label, 'ru', { numeric: true });
      return Number(a.id.replace(/^[MP]/, '')) - Number(b.id.replace(/^[MP]/, ''));
    }),
  ])) as StockCatalogCounts : undefined;
  return { accept, catalogFacets };
}

export function selectStockCatalog<T extends StockCatalogRow>(
  rows: readonly T[], selection: StockCatalogSelection, includeCounts: boolean,
): { rows: T[]; catalogFacets?: StockCatalogCounts } {
  const collector = createStockCatalogCollector(selection, includeCounts, false, true);
  const chosen = rows.filter(row => collector.accept(row));
  return { rows: chosen, catalogFacets: collector.catalogFacets() };
}
