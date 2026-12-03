import { decideInvoice, findOrderContract, resolveSalesParties } from './api.mjs';
import { validInn } from './proposal.mjs';
import { IntakeError } from './store.mjs';

const invoice = /^сч[её]т(?:\s+на\s+оплату)?(?=\s|№|$)/iu;
const amendment = /^дополнительное\s+соглашение(?=\s|№|$)/iu;
const other = /^(?:спецификация|договор|контракт|акт|заказ|коммерческое предложение|сч[её]т-фактура)(?=\s|№|$)/iu;
const documentNo = /^\s*№\s*([\p{L}\d][\p{L}\d./-]{0,49})\s+от\s+(\d{1,2}\.\d{1,2}\.\d{4})$/iu;
const parentNo = /^(?:к|по)\s+(?:договору|контракту)\s*№\s*([\p{L}\d][\p{L}\d./-]{0,49})\s+от\s+(\d{1,2}\.\d{1,2}\.\d{4})$/iu;
const partyLine = /^(Поставщик|Продавец|Покупатель|Плательщик|Исполнитель|Заказчик)\s*:?\s+(.{1,256}?)\s*[,;]?\s+ИНН[:\s]+(\d{10}|\d{12})$/iu;
const roleLabel = /^(?:Поставщик|Продавец|Покупатель|Плательщик|Исполнитель|Заказчик)(?=\s|:|$)/iu;
const referenceStart = /^(?:к|по)\s+(?:договору|контракту)(?=\s|№|$)/iu;
const review = (message, evidence) => ({ version: 1, handler: null, message, evidence });
const proof = row => ({ ...row.location, quote: row.text });

function details(match) {
  if (!match) return null;
  const [day, month, year] = match[2].split('.');
  const date = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  const numeric = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(numeric) || new Date(numeric).toISOString().slice(0, 10) !== date) return null;
  return { number: match[1], date };
}

export function pageRows(pages) {
  return pages.flatMap((page, index) => page.split(/\r?\n/u).map(text => ({
    text: text.trim(), location: { page: index + 1 },
  })).filter(row => row.text));
}

export function sheetRows(book) {
  return (book.headingRows || []).map(cells => ({
    text: cells.map(c => c.value).join(' '), location: { sheet: book.sheet, cells: cells.map(c => c.address) },
  }));
}

export function invoiceRoute(kind, document, parties, matched, evidence) {
  return { version: 1, handler: kind === 'supplier_invoice' ? 'invoices' : 'contracts', kind,
    direction: kind === 'supplier_invoice' ? 'incoming' : 'outgoing', document, parties, matched, evidence };
}

// A title alone never determines which party is our company. All lookups use the
// authenticated, read-only client already bound to the incoming batch.
export async function classifyRows(rows, api, { workbook = false, routingIssue } = {}) {
  const heads = rows.filter(row => invoice.test(row.text) || amendment.test(row.text) || other.test(row.text));
  if (!heads.some(row => invoice.test(row.text) || amendment.test(row.text))) return null;
  const evidence = heads.slice(0, 8).map(proof);
  if (heads.length !== 1 || routingIssue) return review(routingIssue || 'В оригинале несколько деловых заголовков. Разделите документы.', evidence);
  const title = heads[0];
  const isAmendment = amendment.test(title.text);
  // Existing model-backed PDF invoice processing already checks page citations,
  // parties and amounts. Intercept only a conflicting bundle or an amendment.
  if (!workbook && !isAmendment) return null;
  const header = title.text.replace(isAmendment ? amendment : invoice, '').replace(/\u00ad/gu, '-');
  const doc = details(documentNo.exec(header));
  if (!doc || header.trimStart()[0] !== '№') return review('Сверьте номер и дату документа в заголовке.', evidence);
  const extraTax = rows.find(row => /(?<!\p{L})КПП(?!\p{L})/iu.test(row.text));
  if (extraTax) return review('В оригинале указан КПП. Сверьте его с карточкой организации.', [...evidence, proof(extraTax)]);
  const parties = {};
  for (const row of rows.filter(row => roleLabel.test(row.text))) {
    evidence.push(proof(row));
    const match = partyLine.exec(row.text);
    if (!match || !validInn(match[3])) return review('Проверьте подпись стороны, название и ИНН в указанной строке.', evidence);
    const role = match[1].toLowerCase();
    const allowed = isAmendment ? ['исполнитель', 'заказчик'] : ['поставщик', 'продавец', 'покупатель', 'плательщик'];
    if (!allowed.includes(role)) return review('Роль стороны не соответствует заголовку документа.', evidence);
    const key = ['исполнитель', 'поставщик', 'продавец'].includes(role) ? 'seller' : 'buyer';
    if (parties[key]) return review('В оригинале несколько строк с одной ролью. Проверьте стороны.', evidence);
    parties[key] = { name: match[2], inn: match[3] };
  }
  if (!parties.seller || !parties.buyer || parties.seller.inn === parties.buyer.inn) return review('Нужны две различные стороны с подписанными ИНН.', evidence);
  try {
    if (!isAmendment) {
      const result = await decideInvoice(api, parties);
      const kind = result.kind;
      const matched = result.parties || await resolveSalesParties(api, parties);
      return invoiceRoute(kind, doc, parties, matched, evidence);
    }
    const links = rows.filter(row => referenceStart.test(row.text));
    evidence.push(...links.slice(0, 6).map(proof));
    const reference = links.length === 1 && details(parentNo.exec(links[0].text.replace(/\u00ad/gu, '-')));
    if (!reference) return review('Нужна одна явная ссылка на номер и дату исходного договора.', evidence);
    const matched = await resolveSalesParties(api, parties);
    const contract = await findOrderContract(api, reference, matched, parties);
    return { version: 1, handler: 'contracts', kind: 'amendment', direction: 'sales', document: doc,
      reference, contractId: contract.id ?? contract._id, parties, matched, evidence };
  } catch (error) {
    if (!(error instanceof IntakeError) || error.code !== 'QUESTION') throw error;
    return review(error.message, evidence);
  }
}
