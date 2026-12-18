// В расчёте храним копейки. Каждую наценку округляем отдельно, как при выгрузке.
const scaled = (n, k) => BigInt(Math.round(n * k));
const markup = (price, pct) => (price * (10000n + scaled(pct, 100)) + 5000n) / 10000n;

export function amountOf({ basePrice, quantity, markupPct }, companyPct = 0) {
  if (!(basePrice > 0) || !(quantity > 0) || ![basePrice, quantity, markupPct ?? 0, companyPct].every(Number.isFinite)) return null;
  const price = markup(markup(scaled(basePrice, 100), markupPct ?? 0), companyPct);
  const sum = (price * scaled(quantity, 1000) + 500n) / 1000n;
  return { price: Number(price) / 100, sum: Number(sum) / 100 };
}

export function totalOf(lines, pct) {
  let total = 0, count = 0;
  for (const line of lines) {
    const value = amountOf(line, pct);
    if (value) { total += Math.round(value.sum * 100); count++; }
  }
  return count ? total / 100 : null;
}

function numberOf(value, label, decimals = 2, percent = false) {
  const raw = String(value ?? '').replace(/[\s\u00a0]/g, '').replace(',', '.');
  const n = Number(raw);
  if (!/^-?\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(n) || (raw.split('.')[1]?.length || 0) > decimals) {
    throw new Error(label + ' — укажите число, до ' + decimals + ' знаков после запятой');
  }
  if (percent && (n < -50 || n > 200)) throw new Error(label + ' — от −50 до 200 %');
  if (!percent && n <= 0) throw new Error(label + ' — больше нуля');
  if (!percent && n > (decimals === 3 ? 1000000 : 1000000000)) throw new Error(label + ' превышает допустимое значение');
  return n;
}

const text = (value) => String(value ?? '').trim();

export const percentage = (value, label = 'Наценка') => numberOf(value, label, 2, true);

export function templateBody(value) {
  if (!value) throw new Error('Дождитесь загрузки шаблона фирмы.');
  const { layout, accent, photoSide } = value;
  const fontSize = Number(value.fontSize);
  if (!['classic', 'compact', 'photo'].includes(layout) || !['left', 'right'].includes(photoSide) ||
      !/^#[\da-f]{6}$/i.test(accent) || !Number.isInteger(fontSize) || fontSize < 8 || fontSize > 12) {
    throw new Error('Проверьте оформление шаблона.');
  }
  const result = { layout, accent: accent.toLowerCase(), fontSize, photoSide };
  for (const key of ['payment', 'delivery', 'warranty', 'details']) {
    result[key] = text(value[key]);
    if (/[<>]/.test(result[key])) throw new Error('В условиях и реквизитах нельзя использовать угловые скобки.');
  }
  const terms = [result.payment && 'Оплата: ' + result.payment, result.delivery && 'Поставка: ' + result.delivery,
    result.warranty && 'Гарантия: ' + result.warranty].filter(Boolean).join('\n');
  if (terms.length > 3000) {
    throw new Error('Сократите условия оплаты, поставки или гарантии. Вместе с заголовками и переносами строк получилось ' +
      terms.length + ' знаков из 3000 допустимых.');
  }
  return result;
}

export const canIssue = p => !p.issued && p.ready && p.companies.length > 0 && p.companies.every(f => f.approved === true);

// Прежние выпуски C337 остаются доступны по одному файлу. Общий ZIP требует снимков и согласований.
export const canDownloadIssuedZip = p => !!p.issued && p.ready && p.lines.length > 0 &&
  p.companies.length > 0 && p.companies.length === p.issued.items.length &&
  p.companies.every(f => f.template && f.approved === true);

// Список полей намеренно закрытый. Артикул, изображение и номер исходной строки задаёт сервер.
export function lineBody(line) {
  const name = text(line.name), unit = text(line.unit);
  if (!name || !unit) throw new Error('Укажите название и единицу измерения');
  const priceUrl = text(line.priceUrl);
  if (priceUrl) {
    let url;
    try { url = new URL(priceUrl); } catch { /* подсказка ниже */ }
    if (!url || !/^https?:\/\/[^/\\\s]/i.test(priceUrl) || /[\s\\]/.test(priceUrl) || url.username || url.password) {
      throw new Error('Укажите ссылку на цену по HTTP или HTTPS без логина и пароля');
    }
  }
  return {
    sourceKey: line.sourceKey, name, description: text(line.description), unit,
    quantity: numberOf(line.quantity, 'Количество', 3), productId: line.productId || null,
    basePrice: text(line.basePrice) ? numberOf(line.basePrice, 'Цена') : null,
    markupPct: percentage(line.markupPct ?? 0),
    priceSource: text(line.priceSource), priceUrl, review: text(line.review),
  };
}

// После обрыва проверяем все поля перед повтором, в том числе порядок одноимённых строк и фирм.
export function projectReview(original, sent) {
  function fingerprint(p) {
    return JSON.stringify([
      p.customer, p.companies.map(c => [c.companyId, c.markupPct, c.template && templateBody(c.template)]), p.lines.map(lineBody),
    ]);
  }
  const asked = fingerprint(sent);
  return {
    matches: next => sent.version === next.version && fingerprint(next) === asked,
    compare: fresh => ({
      facts: [{ label: 'Версия черновика', current: String(fresh.version), asked: String(sent.version) }],
      savedValues: fingerprint(fresh) === asked,
      mayRetry: !fresh.issued && fresh.version === sent.version && fingerprint(fresh) === fingerprint(original) && fingerprint(fresh) !== asked,
    }),
  };
}

export function estimatedPrice(line) {
  return Number(line.basePrice) > 0 && /^АНАЛОГ\s*·/iu.test((line.review || '').trimStart());
}

// В просмотр передаём только снимок оформления. Идентификатор и версия берутся из карточки.
export function previewBody(project, companyId, draft) {
  if (project.issued || !Number.isInteger(project.version) || project.version < 1 ||
      !companyId || project.companies.filter(f => f.companyId === companyId).length !== 1) {
    throw new Error('Проверьте фирму и версию черновика КП.');
  }
  return { version: project.version, companyId, template: templateBody(draft) };
}

// PATCH принимает весь проект. Сохраняем исходную последовательность строк и всех фирм.
export function applyTemplateBody(project, companyId, draft) {
  const { version, template } = previewBody(project, companyId, draft);
  return {
    version, customer: project.customer ?? '', lines: project.lines.map(lineBody),
    companies: project.companies.map(f => ({
      // Без template сервер оставляет исходный снимок соседней фирмы без нормализации.
      companyId: f.companyId, markupPct: f.markupPct, ...(f.companyId === companyId ? { template } : {}),
    })),
  };
}
