export type IntakeCard = {
  id: string;
  name: string;
  invoiceName?: string;
  article?: string;
  sku?: string;
  internalArticle?: string;
  colors?: string[];
  unit: string;
  deleted?: boolean;
};

type Match = { kind: 'link'; id: string } | { kind: 'create' } | { kind: 'review'; reason: string };

export function normalizeIntake(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').toLowerCase() : '';
}

const normalize = normalizeIntake;
const codes = (card: IntakeCard) => [card.article, card.internalArticle, card.sku].map(normalize);

function normalizeUnit(value: string): string {
  const unit = normalize(value);
  return unit === 'шт.' ? 'шт' : unit;
}

// Дополнительная страховка после отбора товарных строк доверенным планом.
const nonGoods = /(?:^|[^\p{L}\p{N}])(?:услуг[а-яё]*|усл|аванс[а-яё]*|предоплат[а-яё]*|доставк[а-яё]*|перевозк[а-яё]*|монтаж|работ[а-яё]*|аренд[а-яё]*|фрахт|оплата)(?![\p{L}\p{N}])/u;

export function matchIntakeMaterial(
  line: { title: string; unit: string; article: string; internalArticle?: string; color?: string },
  cards: IntakeCard[],
): Match {
  const title = normalize(line.title);
  const article = normalize(line.article);
  const unit = normalizeUnit(line.unit);
  const internal = normalize(line.internalArticle);
  const color = normalize(line.color);
  if (!article || !title || !unit) {
    return { kind: 'review', reason: 'Не заполнены артикул, название или единица' };
  }
  if (nonGoods.test(title) || nonGoods.test(unit)) {
    return { kind: 'review', reason: 'Возможная услуга или аванс' };
  }

  // Не отсекаем архив и другие единицы: они тоже исключают безопасное создание.
  const candidates = cards.filter(card =>
    codes(card).includes(article) || (internal && codes(card).includes(internal)) || normalize(card.name) === title || normalize(card.invoiceName) === title,
  );
  if (!candidates.length) return { kind: 'create' };
  if (candidates.length > 1) return { kind: 'review', reason: 'Несколько подходящих карточек' };

  const card = candidates[0];
  if (card.deleted) return { kind: 'review', reason: 'Карточка в архиве' };
  if (!normalize(card.id) || !normalize(card.name)) {
    return { kind: 'review', reason: 'Нет идентификатора или названия карточки' };
  }
  if (internal && ![card.sku, card.internalArticle, card.article].some(code => normalize(code) === internal)) {
    return { kind: 'review', reason: 'Не совпадает внутренний код' };
  }
  const colors = Array.isArray(card.colors) ? card.colors.map(normalize) : [];
  if ((color || colors.length) && (!color || colors.filter(c => c === color).length !== 1)) {
    return { kind: 'review', reason: 'Уточните цвет позиции' };
  }
  if (normalize(card.article) !== article) return { kind: 'review', reason: 'Не совпадает артикул' };
  if (normalize(card.name) !== title && normalize(card.invoiceName) !== title) {
    return { kind: 'review', reason: 'Не совпадает полное название' };
  }
  if (normalizeUnit(card.unit) !== unit) return { kind: 'review', reason: 'Не совпадает единица' };
  return { kind: 'link', id: card.id };
}
