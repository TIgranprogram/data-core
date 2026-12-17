/** C346. Маркировка абразивного круга относится только к читаемому названию позиции. */
export const WHEEL_AXES = ['wheelKind', 'outerDiameter', 'wheelThickness', 'bore', 'grit'] as const;
export type WheelAxis = typeof WHEEL_AXES[number];
export type WheelSpecs = Partial<Record<WheelAxis, string>>;

const KINDS = ['Лепестковый', 'Отрезной', 'Шлифовальный', 'Зачистной', 'Фибровый'];
const SIZE = /(?<![\p{L}\d.,/-])(?:[Ø⌀Ф]\s*)?(\d{1,4}(?:[.,]\d{1,3})?(?:\s*[xх×*]\s*\d{1,4}(?:[.,]\d{1,3})?)+)(?:\s*мм)?(?![\p{L}\d/]|[.,]\d|\s*[xх×*])/giu;
const DIAMETER = /(?<![\p{L}\d.,/-])(?:[Ø⌀Ф]\s*)?(\d{1,4}(?:[.,]\d{1,3})?)\s*мм(?![\p{L}\d])/giu;
const number = (value: string) => Number(value.replace(',', '.'));
const label = (value: number) => String(value).replace('.', ',');

export function wheelSpecs(name: string): WheelSpecs | undefined {
  // После пометки артикула могут идти и размеры, и P-коды из кода поставщика.
  name = name.split(/(?<![\p{L}\d])(?:арт(?:икул)?|sku)(?![\p{L}\d])/iu, 1)[0];
  const words = name.toLowerCase().split(/[^\p{L}\d]+/u);
  if (!words.includes('круг') && !words.includes('диск')) return;
  const kinds = KINDS.filter(kind => words.includes(kind.toLowerCase()));
  if (kinds.length !== 1 || words.includes('пильный')) return;
  const wheelKind = kinds[0];
  const specs: WheelSpecs = { wheelKind };
  const grits = new Set(Array.from(name.matchAll(/(?<![\p{L}\d-])[pр]\s*([1-9]\d{0,3})(?![\p{L}\d]|[.,]\d)/giu), m => 'P' + m[1]));
  if (grits.size === 1) specs.grit = [...grits][0];

  const sizes = [...name.matchAll(SIZE)];
  if (!sizes.length && !/\d\s*[xх×*]\s*\d/iu.test(name)) {
    // У шлифовального круга на липучке встречается только диаметр.
    const single = [...name.matchAll(DIAMETER)];
    if (single.length === 1 && wheelKind === 'Шлифовальный' && number(single[0][1]) > 0) {
      specs.outerDiameter = label(number(single[0][1]));
    }
  }
  if (sizes.length !== 1) return specs;
  const values = sizes[0][1].split(/[xх×*]/iu).map(number);
  const [outer, second, third] = values;
  if (values.length > 3 || values.some(n => n <= 0) || outer <= second || outer <= third) return specs;
  specs.outerDiameter = label(outer);
  if (values.length === 2) {
    if (wheelKind === 'Лепестковый' || wheelKind === 'Фибровый') specs.bore = label(second);
  } else if (wheelKind === 'Отрезной' || wheelKind === 'Зачистной') {
    // У поставщиков встречаются оба порядка (125×1×22,2 и 125×22,2×1).
    // Распознаём только явно различимые ряды с типовой посадкой.
    const seats = [16, 20, 22, 22.2, 22.23, 25.4, 32];
    if (seats.includes(second) !== seats.includes(third)) {
      specs.bore = label(seats.includes(second) ? second : third);
      specs.wheelThickness = label(seats.includes(second) ? third : second);
    }
  }
  return specs;
}
