import { BadRequestException } from '@nestjs/common';
import { escapeRe } from '../../common/list-query';

const literal = (text: string) => new RegExp(escapeRe(text).replace(/[её]/gi, '[её]'), 'i');

/** Номер ищем целиком со знаками, слова о товаре — в пределах одной строки и её карточки. */
export function invoiceSearch(query?: string) {
  if (query == null) return null;
  if (typeof query !== 'string' || query.length > 256 || query.includes('\0')) {
    throw new BadRequestException('Поиск счетов — одна строка до 256 символов');
  }
  const text = query.trim();
  if (!text) return null;
  const words = [...new Set(text.toLowerCase().split(/\s+/))];
  if (words.length > 12) throw new BadRequestException('Для поиска счетов укажите не более 12 разных слов');
  const header = [{ no: literal(text) }, { $and: words.map(word => ({ supplierName: literal(word) })) }];
  const terms = words.length > 2 ? words.filter(word => word !== 'для') : words;
  const line = { $and: terms.map(word => {
    // Учитываем обе формы «сидение»/«сиденье». Слово «трибуна» требует своего совпадения.
    const name = literal(word.replace(/^(сиден)(?:[иь](?:[еяюй]|ем|ям[и]?|ях)?)$/, '$1').replace(/^(трибун)[аыуе]$/, '$1'));
    const code = literal(word);
    return { $or: [{ title: name }, { article: code }, {
      material: { $elemMatch: { deletedAt: null, $or: [{ name }, { fullName: name }, { invoiceName: name }, { article: code }] } },
    }] };
  }) };
  return { header, line };
}
